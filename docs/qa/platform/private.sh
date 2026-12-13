#!/usr/bin/env bash
# Standalone GitHub-hosted Linux runner. No repository build or external service.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?Run on an isolated GitHub-hosted runner}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
stage="$(mktemp -d "$RUNNER_TEMP/botcamp-private.XXXXXXXXXX")"
: "${BOTCAMP_RELEASE_VERSION:?Expected original archive version}"
[[ ${BOTCAMP_QA_PLATFORM:-} == linux ]]
current="$(cd "${1:?Supply the original release directory}" && pwd)"
python3 -B "$script_dir/payload.py" "$current"
archive="BotCamp-$BOTCAMP_RELEASE_VERSION-portable.tar.gz"
cp "$current/$archive" "$stage/$archive"
cmp "$current/$archive" "$stage/$archive"
cd "$stage"
# Verify the fix with restrictive unpack permissions.
(umask 077; tar -xzf "$archive")
cd "${archive%.tar.gz}"

# Keep the candidate image and network. Use sibling directories on this job's
# new volume so the live database, snapshot and restored copy never overlap.
cat > "$stage/directories.yml" <<'YAML'
services:
  api:
    environment:
      BOTCAMP_PLATFORM_DB_PATH: /app/.botcamp-data/${QA_DATABASE:?missing QA_DATABASE}
      BOTCAMP_VERIFY_PRIVATE_ARCHIVE: "${BOTCAMP_RELEASE_VERSION:?missing version}"
  worker:
    environment:
      BOTCAMP_PLATFORM_DB_PATH: /app/.botcamp-data/${QA_DATABASE:?missing QA_DATABASE}
YAML

project="botcamp_qa_$(openssl rand -hex 12)"
network="${project}_botcamp_airgapped"
stack=(docker compose --project-name "$project" -f deploy/docker-compose.private.yml -f "$stage/directories.yml")
export QA_DATABASE=live/platform.sqlite
"${stack[@]}" config --quiet
# Scope cleanup exclusively to this run's random, freshly created Compose project.
trap '"${stack[@]}" down --volumes' EXIT
previous_api=''
previous_worker=''
recreate() {
  local api worker id
  "${stack[@]}" up --detach --force-recreate --wait --wait-timeout 120 "$@" || { "${stack[@]}" logs --tail=14 api; return 1; }
  api="$("${stack[@]}" ps -q api)"
  worker="$("${stack[@]}" ps -q worker)"
  [[ -n "$api" && -n "$worker" && "$api" != "$previous_api" && "$worker" != "$previous_worker" ]]
  [[ "$(docker network inspect --format '{{.Internal}}' "$network")" == true ]]
  for id in "$api" "$worker"; do
    [[ "$(docker inspect --format '{{.State.Running}}' "$id")" == true ]]
    [[ "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$id")" == 1 ]]
    [[ "$(docker inspect --format '{{range $key, $_ := .NetworkSettings.Networks}}{{$key}}{{end}}' "$id")" == "$network" ]]
  done
  previous_api="$api"
  previous_worker="$worker"
  echo 'API and worker recreated on a single internal Docker network'
}
probe() {
  "${stack[@]}" exec -T api node --input-type=module - "$1" "$BOTCAMP_RELEASE_VERSION" < "$script_dir/container.mjs"
}

recreate --build
probe seed
recreate --no-build
probe snapshot
export QA_DATABASE=restored/botcamp.sqlite
recreate --no-build
probe restore
recreate --no-build
probe restart
export QA_DATABASE=live/platform.sqlite
recreate --no-build
probe original
echo 'Private archive persistence and isolated restore passed'
