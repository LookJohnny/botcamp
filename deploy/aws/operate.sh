#!/usr/bin/env bash
# systemd supplies EnvironmentFiles. For manual operations, read the same root-only files.
set -euo pipefail
umask 077
cd /opt/botcamp
if [[ "${1:-}" == admission || "${1:-}" == ingress ]]; then
  [[ "$EUID" == 0 ]] || exit 1
  set -a
  source /etc/botcamp/region.env
  source /etc/botcamp/ingress.env
  source /etc/botcamp/images.env
  set +a
fi
export COMPOSE_DISABLE_ENV_FILE=1
[[ "$BOTCAMP_REGION:$AWS_REGION" == cn:cn-northwest-1 || "$BOTCAMP_REGION:$AWS_REGION" == us:us-east-1 ]]
mountpoint -q /srv/botcamp
disk=$(findmnt -no SOURCE /srv/botcamp)
[[ -b "$disk" && "$(lsblk -dn -o SERIAL "$disk" | xargs)" == "${BOTCAMP_VOLUME_ID/-/}" ]]
stack=(docker compose -p "botcamp-$BOTCAMP_REGION" -f deploy/docker-compose.region.yml -f deploy/aws/compose.yml)
case "${1:-}" in
  admission)
    shift
    [[ "${1:-}" != issue || ! -t 1 ]] || { echo 'Redirect invitation to a protected file.' >&2; exit 2; }
    exec "${stack[@]}" exec -T -e BOTCAMP_ADMISSION_OPERATOR=1 api node services/api/dist/cli.js admission "$@"
    ;;
  ingress)
    # Service restarts always resume in pilot mode. Bind each public switch to
    # the exact site and release, independently of the security group change.
    case "${2:-}" in
      public)
        [[ "$#" == 4 && "$3" == "$BOTCAMP_DOMAIN" && "$4" == "$BOTCAMP_IMAGE" ]] ||
          { echo 'Confirm the approved site and image tag.' >&2; exit 2; }
        stack+=(-f deploy/aws/public.yml)
        ;;
      pilot)
        [[ "$#" == 2 ]] || exit 2
        "${stack[@]}" stop -t 10 caddy
        ;;
      *) echo 'Usage: operate.sh ingress pilot | ingress public DOMAIN IMAGE' >&2; exit 2 ;;
    esac
    "${stack[@]}" config --quiet
    "${stack[@]}" up --no-build --pull never --no-deps --force-recreate -d --wait --wait-timeout 60 caddy
    ;;
  start)
    install -d -m 0700 /run/botcamp
    tmp=$(mktemp /run/botcamp/pair.XXXXXXXX)
    trap 'unlink "$tmp"' EXIT
    aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$BOTCAMP_SECRET_ID" \
      --query SecretString --output text --no-cli-pager > "$tmp"
    [[ "$(wc -c < "$tmp")" -eq 65 ]] && grep -Eq '^[[:xdigit:]]{64}$' "$tmp" || exit 1
    install -m 0400 -o 1000 -g 1000 "$tmp" "$BOTCAMP_RELAY_SECRET_FILE"
    "${stack[@]}" config --quiet
    "${stack[@]}" up --no-build --pull never --force-recreate -d --wait --wait-timeout 120
    "${stack[@]}" exec -T api node -e '
      fetch("http://127.0.0.1:4020/v1/regions/info").then(r => r.json()).then(info => {
        if (info.region !== process.env.BOTCAMP_REGION) process.exit(1);
      })'
    ;;
  stop) "${stack[@]}" stop -t 30 ;;
  backup)
    # Update the freshness marker only after S3 acknowledges all bytes.
    if [[ "${BOTCAMP_PAIRED_CHECKPOINTS:-0}" == 1 ]]; then
      if receipt=$(python3 -IB deploy/aws/checkpoint.py capture); then
        printf '%s\n' "$receipt"
      else
        printf '%s\n' "$receipt" >&2
        # A busy queue must never prevent an independent local backup.
        case "$receipt" in
          *QUEUE_NOT_DRAINED*|*RECEIPT_GAP*) bash deploy/aws/backup.sh upload ;;
          *) exit 1 ;;
        esac
      fi
    else
      bash deploy/aws/backup.sh upload
    fi
    touch /srv/botcamp/last-upload
    ;;
  metrics)
    # Only export aggregates. A missing metric is a failed check, never a healthy sample.
    ready=0
    if sample=$("${stack[@]}" exec -T api node -e '
      const read = async path => {
        const r = await fetch("http://127.0.0.1:4020/"+path, {signal:AbortSignal.timeout(5000)});
        if (!r.ok) throw Error("probe failed");
        return r.text();
      };
      (async () => {
        await read("readyz");
        const raw = await read("metrics");
        const value = /^botcamp_region_oldest_pending_seconds ([0-9.]+)$/m.exec(raw);
        if (!value) process.exit(1);
        console.log(value[1]);
      })()' 2>/dev/null) && [[ "$sample" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
      ready=1
    fi
    used=$(df -P /srv/botcamp / | awk 'NR>1 {gsub(/%/,"",$5); if ($5+0>n) n=$5+0} END {print n+0}')
    hours=999
    if [[ -f /srv/botcamp/last-upload ]]; then
      uploaded=$(stat -c %Y /srv/botcamp/last-upload)
      now=$(date +%s)
      # Clock rollback cannot establish a successful recent upload.
      if (( uploaded <= now )); then hours=$(( (now - uploaded) / 3600 )); fi
    fi
    fits=0
    if fit=$(bash deploy/aws/backup.sh capacity | python3 -I -c 'import sys,json;print(json.load(sys.stdin)["capacity_ok"])') && [[ "$fit" == 1 ]]; then
      fits=1
    fi
    peer=0
    latency=0
    age=999
    if observation=$(python3 -IB deploy/aws/checkpoint.py observe); then
      read -r peer latency age < <(python3 -I -c 'import sys,json; v=json.load(sys.stdin); print(int(v["peer_ok"]),int(v["peer_ms"]),int(v["pair_age_hours"]))' <<<"$observation")
      if [[ "${BOTCAMP_PAIRED_CHECKPOINTS:-0}" == 1 ]]; then printf '%s\n' "$observation"; fi
    fi
    extra=("MetricName=PeerReachable,Value=$peer" "MetricName=BackupFits,Value=$fits")
    # Missing data is breaching. Only a measured zero can indicate a drained queue.
    if [[ "$ready" == 1 ]]; then extra+=("MetricName=PendingSeconds,Value=$sample"); fi
    if [[ "$peer" == 1 ]]; then extra+=("MetricName=PeerLatencyMs,Value=$latency"); fi
    if [[ "${BOTCAMP_PAIRED_CHECKPOINTS:-0}" == 1 ]]; then extra+=("MetricName=PairedAgeHours,Value=$age"); fi
    aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace "BotCamp/$BOTCAMP_REGION" \
      --metric-data "MetricName=Ready,Value=$ready" "MetricName=DiskUsedPercent,Value=$used" \
        "MetricName=BackupAgeHours,Value=$hours" "${extra[@]}"
    ;;
  *) echo 'Usage: operate.sh start|stop|backup|metrics|admission|ingress' >&2; exit 2 ;;
esac
