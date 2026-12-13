#!/usr/bin/env bash
# Run on a dedicated AL2023 host from the checksum-verified archive.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "$#" == 1 && -f /etc/botcamp/region.env && -f images.tar ]] || {
  echo "Run as root from the release directory. Specify existing or the exact NEW volume ID." >&2
  exit 2
}
source /etc/botcamp/region.env
# Validate the reviewed access file before touching disks or the running site.
[[ -f /etc/botcamp/ingress.env ]] || { echo 'Install the reviewed ingress_bootstrap first.' >&2; exit 2; }
python3 -I - <<'PYTHON'
import ipaddress, pathlib, re
text = pathlib.Path('/etc/botcamp/ingress.env').read_text()
cfg = re.fullmatch(r'BOTCAMP_PEER_IPV4=([0-9.]+)\nBOTCAMP_REGION_ADMISSION=(closed|invite|open)\n?', text)
if not cfg or str(ipaddress.IPv4Address(cfg.group(1))) != cfg.group(1):
    raise SystemExit('Invalid ingress.env')
PYTHON
[[ "$BOTCAMP_REGION:$AWS_REGION" == cn:cn-northwest-1 || "$BOTCAMP_REGION:$AWS_REGION" == us:us-east-1 ]]
[[ "$BOTCAMP_VOLUME_ID" =~ ^vol-[0-9a-f]+$ ]]
disk=$(lsblk -dnpo NAME,SERIAL | awk -v serial="${BOTCAMP_VOLUME_ID/-/}" '$2==serial {print $1}')
[[ -b "$disk" && "$(lsblk -dn -o SERIAL "$disk" | xargs)" == "${BOTCAMP_VOLUME_ID/-/}" ]]
[[ "$(aws sts get-caller-identity --region "$AWS_REGION" --query Account --output text)" == "$BOTCAMP_BACKUP_BUCKET_OWNER" ]]
aws s3api complete-multipart-upload --generate-cli-skeleton input | grep '"IfNoneMatch"' >/dev/null
if [[ "$1" == "$BOTCAMP_VOLUME_ID" && "$(blkid -s LABEL -o value "$disk" || true)" != "bc-$BOTCAMP_REGION" ]]; then
  # Only initialize an explicitly named, unused, dedicated data disk.
  types=$(lsblk -n -o TYPE "$disk" | xargs)
  mounts=$(lsblk -n -o MOUNTPOINTS "$disk" | xargs)
  signatures=$(wipefs -n --noheadings -o TYPE "$disk")
  [[ "$types" == disk && -z "$mounts" && -z "$signatures" ]] || {
    echo 'Disk already in use. Review it and use existing.' >&2; exit 1
  }
  mkfs.xfs -L "bc-$BOTCAMP_REGION" "$disk"
else
  [[ ( "$1" == existing || "$1" == "$BOTCAMP_VOLUME_ID" ) && "$(blkid -s LABEL -o value "$disk")" == "bc-$BOTCAMP_REGION" ]]
fi
uuid=$(blkid -s UUID -o value "$disk")
[[ "$uuid" =~ ^[a-f0-9-]{36}$ ]]
if mountpoint -q /srv/botcamp; then
  [[ "$(findmnt -no SOURCE /srv/botcamp)" -ef "$disk" ]]
fi
dnf install -y docker
install -d /usr/local/lib/docker/cli-plugins /etc/systemd/system/docker.service.d
install -m 0755 docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
cat >/etc/systemd/system/srv-botcamp.mount <<EOF
[Mount]
What=/dev/disk/by-uuid/$uuid
Where=/srv/botcamp
Type=xfs
Options=nodev,nosuid,noexec
EOF
cat >/etc/systemd/system/docker.service.d/botcamp.conf <<'EOF'
[Unit]
Requires=srv-botcamp.mount
After=srv-botcamp.mount
EOF
systemctl daemon-reload
systemctl start srv-botcamp.mount
[[ "$(findmnt -no SOURCE /srv/botcamp)" -ef "$disk" ]]
if [[ "$1" == existing ]]; then
  [[ -s /srv/botcamp/data/platform.sqlite ]] || { echo 'Missing regional data. Restore it offline first.' >&2; exit 1; }
elif [[ -d /srv/botcamp/data ]] && [[ -n "$(find /srv/botcamp/data -mindepth 1 -print -quit)" ]]; then
  echo 'This disk already has regional data. Review it and use existing.' >&2
  exit 1
fi
install -d -m 0700 -o 1000 -g 1000 /srv/botcamp/data
install -d -m 0700 /srv/botcamp/checkpoints /srv/botcamp/staging
install -d -m 0755 /srv/botcamp/checkpoints/exchange
systemctl enable --now docker
docker load -i images.tar
if [[ -f /etc/systemd/system/botcamp.service ]]; then
  systemctl stop botcamp-backup.timer botcamp-metrics.timer
  # Let in-flight exports finish before replacing any binaries or containers.
  for task in botcamp-backup botcamp-metrics; do
    while true; do
      pid=$(systemctl show "$task.service" -p MainPID --value)
      [[ "$pid" =~ ^[0-9]+$ ]]
      [[ "$pid" != 0 ]] || break
      sleep 5
    done
    systemctl stop "$task.service"
  done
  systemctl stop botcamp.service
fi
install -d -m 0700 /opt/botcamp
cp -R deploy /opt/botcamp/
install -m 0600 images.env /etc/botcamp/images.env
for op in start backup metrics; do
  service=botcamp-$op
  [[ "$op" != start ]] || service=botcamp
  file="/etc/systemd/system/$service.service"
  cat >"$file" <<EOF
[Unit]
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service srv-botcamp.mount
[Service]
Type=oneshot
EnvironmentFile=/etc/botcamp/region.env
EnvironmentFile=/etc/botcamp/ingress.env
EnvironmentFile=/etc/botcamp/images.env
WorkingDirectory=/opt/botcamp
ExecStart=/bin/bash deploy/aws/operate.sh $op
EOF
  if [[ "$op" == start ]]; then
    cat >>"$file" <<'EOF'
RemainAfterExit=yes
TimeoutStartSec=240
Restart=on-failure
RestartSec=30
ExecStop=/bin/bash deploy/aws/operate.sh stop
[Install]
WantedBy=multi-user.target
EOF
  else
    schedule=OnUnitActiveSec=60s
    if [[ "$op" == backup ]]; then
      # Both sites take a snapshot on the same UTC boundary, independent of boot time.
      schedule="OnCalendar=*-*-* 05:00:00 UTC"
      cat >>"$file" <<'EOF'
Restart=on-failure
RestartSec=15min
[Unit]
Requisite=botcamp.service
After=botcamp.service
EOF
    fi
    cat >"/etc/systemd/system/$service.timer" <<EOF
[Timer]
OnActiveSec=60s
$schedule
AccuracySec=5s
[Install]
WantedBy=timers.target
EOF
  fi
done
systemctl daemon-reload
systemctl enable --now botcamp.service
systemctl enable --now botcamp-backup.timer botcamp-metrics.timer
