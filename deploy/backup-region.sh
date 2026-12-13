#!/usr/bin/env bash
# Run on the region's own host with the same environment as docker-compose.region.yml.
set -euo pipefail
umask 077
case "${BOTCAMP_REGION:-}" in
  cn|us) ;;
  *) echo 'Set BOTCAMP_REGION to cn or us.' >&2; exit 2 ;;
esac
check_home='
  const [, region, peerUrl, concurrency, requested] = process.argv;
  const capacity = requested === "capacity";
  const bundle = capacity ? undefined : requested;
  if (!/^\d+$/.test(concurrency) || Number(concurrency) < 1 || Number(concurrency) > 16) process.exit(1);
  const peer = new URL(peerUrl);
  if (peer.protocol !== "https:" || peer.href !== peer.origin + "/") process.exit(1);
  const path = bundle ? require("node:path").join(bundle, "botcamp.sqlite") : process.env.BOTCAMP_PLATFORM_DB_PATH;
  const db = new (require("node:sqlite").DatabaseSync)(path, {readOnly:true});
  const home = db.prepare("SELECT region, peer_origin FROM region_home WHERE singleton=1").get();
  const origin = (Number(concurrency) > 1 ? "v2:" : "") + peer.origin;
  if (home?.region !== region || home.peer_origin !== origin) process.exit(1);
  if (!bundle && home.region !== process.env.BOTCAMP_REGION) process.exit(1);
  if (capacity) {
    const fs = require("node:fs");
    const scratch = fs.statfsSync("/tmp");
    const data = fs.statfsSync(path);
    db.exec("PRAGMA busy_timeout=1500; BEGIN");
    const pages = db.prepare("PRAGMA page_count").get().page_count;
    const size = db.prepare("PRAGMA page_size").get().page_size;
    const blobs = db.prepare(`SELECT count(*) AS count, coalesce(sum(bytes),0) AS bytes
      FROM (SELECT max(byte_length) AS bytes FROM platform_uploads
            WHERE storage_mode=? GROUP BY blob_relpath)`).get("fs_sha256");
    db.exec("COMMIT");
    console.log(JSON.stringify({
      db_bytes: pages * size, blob_bytes: blobs.bytes, blob_count: blobs.count,
      temp_free: scratch.bavail * scratch.bsize, live_free: data.bavail * data.bsize,
      block_size: Math.max(scratch.bsize, data.bsize)
    }));
  }
  db.close();
  if (bundle) {
    require("node:child_process").execFileSync(process.execPath,
      ["services/api/dist/cli.js", "--verify-backup-dir", bundle]);
  }
'
home_args=("$BOTCAMP_REGION" "${BOTCAMP_PEER_URL:?Set the original peer URL}" "${BOTCAMP_RELAY_CONCURRENCY-1}")
if [[ "${1:-}" == --verify-offline ]]; then
  [[ $# == 2 && "$2" == /* && -d "$2" && "$2" != *,* && "${BOTCAMP_IMAGE:?Set the local API image}" != -* ]]
  # Verify a standalone copy without the production volume, relay key, AWS role or network.
  exec docker run --rm --network none --pull never --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
    --mount "type=bind,source=$2,target=/snapshot,readonly" \
    --entrypoint node "$BOTCAMP_IMAGE" -e "$check_home" "${home_args[@]}" /snapshot
fi
[[ $# == 0 || ( $# == 1 && "${1:-}" == --capacity ) ]]
case "${BOTCAMP_REGION_BACKUP_ROOT:-}" in
  /*) ;;
  *) echo 'Set an absolute BOTCAMP_REGION_BACKUP_ROOT on storage in this region.' >&2; exit 2 ;;
esac

here="$(cd "$(dirname "$0")" && pwd)"
stack=(docker compose -p "botcamp-$BOTCAMP_REGION" -f "$here/docker-compose.region.yml")
if [[ -n "${BOTCAMP_IMAGE:-}" && -n "${BOTCAMP_CADDY_IMAGE:-}" ]]; then
  stack+=(-f "$here/aws/compose.yml")
fi
run_local_api() {
  "${stack[@]}" exec -T api "$@"
}
if [[ "${1:-}" == --capacity ]]; then
  run_local_api node -e "$check_home" "${home_args[@]}" capacity
  exit 0
fi
# Refuse a wrong-region backup before exporting any contents.
run_local_api node -e "$check_home" "${home_args[@]}"

root="$BOTCAMP_REGION_BACKUP_ROOT/$BOTCAMP_REGION"
mkdir -p "$root"
temp="$(run_local_api mktemp -d /tmp/botcamp-region-XXXXXXXX)"
[[ "$temp" =~ ^/tmp/botcamp-region-[[:alnum:]]{8}$ ]]
cleanup_snapshot() {
  run_local_api node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$temp"
}
trap cleanup_snapshot EXIT
run_local_api node services/api/dist/cli.js --backup-dir "$temp/snapshot" >/dev/null
run_local_api node -e "$check_home" "${home_args[@]}" "$temp/snapshot"
# Verify the exported bytes before atomically exposing a finished directory.
run_local_api sh -ec 'cd "$1/snapshot"; find . -type f -exec sha256sum {} \; > ../checksums' sh "$temp"
stage="$(mktemp -d "$root/.copy-XXXXXXXX")"
run_local_api tar -C "$temp/snapshot" -cf - . | tar --no-same-owner -xf - -C "$stage"
chmod 700 "$stage"
run_local_api cat "$temp/checksums" | (cd "$stage"; sha256sum -c - >/dev/null)
target="$root/$(date -u +%Y%m%dT%H%M%SZ)-${stage##*-}"
test ! -e "$target"
mv "$stage" "$target"
printf 'Verified region backup %s\n' "$target"
