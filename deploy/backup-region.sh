#!/usr/bin/env bash
# Run on the region's own host with the same environment as docker-compose.region.yml.
set -euo pipefail
umask 077
case "${BOTCAMP_REGION:-}" in
  cn|us) ;;
  *) echo 'Set BOTCAMP_REGION to cn or us.' >&2; exit 2 ;;
esac
case "${BOTCAMP_REGION_BACKUP_ROOT:-}" in
  /*) ;;
  *) echo 'Set an absolute BOTCAMP_REGION_BACKUP_ROOT on storage in this region.' >&2; exit 2 ;;
esac

here="$(cd "$(dirname "$0")" && pwd)"
stack=(docker compose -p "botcamp-$BOTCAMP_REGION" -f "$here/docker-compose.region.yml")
run_local_api() {
  "${stack[@]}" exec -T api "$@"
}
# Refuse a wrong-region backup before exporting any contents.
run_local_api node -e '
  const db = new (require("node:sqlite").DatabaseSync)(process.env.BOTCAMP_PLATFORM_DB_PATH, {readOnly:true});
  const home = db.prepare("SELECT region FROM region_home WHERE singleton=1").get();
  if (home?.region !== process.argv[1] || home.region !== process.env.BOTCAMP_REGION) process.exit(1);
  db.close();
' "$BOTCAMP_REGION"

root="$BOTCAMP_REGION_BACKUP_ROOT/$BOTCAMP_REGION"
mkdir -p "$root"
temp="$(run_local_api mktemp -d /tmp/botcamp-region-XXXXXXXX)"
[[ "$temp" =~ ^/tmp/botcamp-region-[[:alnum:]]{8}$ ]]
cleanup_snapshot() {
  run_local_api node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$temp"
}
trap cleanup_snapshot EXIT
run_local_api node services/api/dist/cli.js --backup-dir "$temp/snapshot" >/dev/null
run_local_api node services/api/dist/cli.js --verify-backup-dir "$temp/snapshot" >/dev/null
# Verify the exported bytes before atomically exposing a finished directory.
run_local_api sh -ec 'cd "$1/snapshot"; find . -type f -exec sha256sum {} \; > ../checksums' sh "$temp"
stage="$(mktemp -d "$root/.copy-XXXXXXXX")"
run_local_api tar -C "$temp/snapshot" -cf - . | tar --no-same-owner -xf - -C "$stage"
chmod 700 "$stage"
run_local_api cat "$temp/checksums" | (cd "$stage"; sha256sum --check --quiet)
target="$root/$(date -u +%Y%m%dT%H%M%SZ)-${stage##*-}"
test ! -e "$target"
mv "$stage" "$target"
printf 'Verified region backup %s\n' "$target"
