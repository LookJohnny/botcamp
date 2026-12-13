#!/usr/bin/env bash
# Called by systemd with the region and image EnvironmentFiles.
set -euo pipefail
umask 077
cd /opt/botcamp
[[ "$BOTCAMP_REGION:$AWS_REGION" == cn:cn-northwest-1 || "$BOTCAMP_REGION:$AWS_REGION" == us:us-east-1 ]]
mountpoint -q /srv/botcamp
disk=$(findmnt -no SOURCE /srv/botcamp)
[[ -b "$disk" && "$(lsblk -dn -o SERIAL "$disk" | xargs)" == "${BOTCAMP_VOLUME_ID/-/}" ]]
stack=(docker compose -p "botcamp-$BOTCAMP_REGION" -f deploy/docker-compose.region.yml -f deploy/aws/compose.yml)
case "${1:-}" in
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
    pending=0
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
      pending=$sample
    fi
    used=$(df -P /srv/botcamp / | awk 'NR>1 {gsub(/%/,"",$5); if ($5+0>n) n=$5+0} END {print n+0}')
    hours=999
    if [[ -f /srv/botcamp/last-upload ]]; then
      hours=$(( ( $(date +%s) - $(stat -c %Y /srv/botcamp/last-upload) ) / 3600 ))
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
    if [[ "$peer" == 1 ]]; then extra+=("MetricName=PeerLatencyMs,Value=$latency"); fi
    if [[ "${BOTCAMP_PAIRED_CHECKPOINTS:-0}" == 1 ]]; then extra+=("MetricName=PairedAgeHours,Value=$age"); fi
    aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace "BotCamp/$BOTCAMP_REGION" \
      --metric-data "MetricName=Ready,Value=$ready" "MetricName=DiskUsedPercent,Value=$used" \
        "MetricName=BackupAgeHours,Value=$hours" "MetricName=PendingSeconds,Value=$pending" "${extra[@]}"
    ;;
  *) echo 'Usage: operate.sh start|stop|backup|metrics' >&2; exit 2 ;;
esac
