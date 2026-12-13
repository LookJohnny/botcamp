#!/usr/bin/env bash
# On a clean, disposable Linux Docker daemon, from the repository root:
# docker build -t botcamp-regions:ci . && docker pull caddy:2-alpine
# bash deploy/verify-regions.sh
# Add --postgres as a non-root user with matching API dist, Node 24 and
# PostgreSQL 17 binaries to also import both synthetic snapshots locally.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# == 1 && $1 == --postgres ]]; then
  [[ $EUID != 0 && -f services/api/dist/cli.js ]] || {
    echo "Use a non-root account and build the matching API first." >&2
    exit 2
  }
  node --test deploy/aws/postgres/rehearse.test.mjs
elif [[ $# != 0 ]]; then
  echo "Usage: bash deploy/verify-regions.sh [--postgres]" >&2
  exit 2
fi
# The backup helper uses fixed project names. Never attach to or clean up
# existing containers, networks or volumes, including stopped deployments.
export COMPOSE_DISABLE_ENV_FILE=1
unset BOTCAMP_IMAGE BOTCAMP_CADDY_IMAGE
docker image inspect botcamp-regions:ci caddy:2-alpine >/dev/null
containers=$(docker ps -aq)
volumes=$(docker volume ls -q)
networks=$(docker network ls --filter type=custom -q)
if [[ -n "$containers$volumes$networks" ]]; then
  echo "Use an empty disposable Docker daemon for this drill." >&2
  exit 2
fi
umask 077
FIXTURES=$(mktemp -d "${RUNNER_TEMP:-/tmp}/regions.XXXXXXXX")
export FIXTURES
trap 'rm -rf -- "$FIXTURES"' EXIT
export BOTCAMP_RELAY_SECRET_FILE="$FIXTURES/pair.key"
export BOTCAMP_REGION_BACKUP_ROOT="$FIXTURES/backups"
export BOTCAMP_RELAY_CONCURRENCY=4
export CADDY_EMAIL=qa@example.invalid
TEST_PASSWORD=$(openssl rand -hex 24)
export TEST_PASSWORD
openssl rand -hex 32 > "$BOTCAMP_RELAY_SECRET_FILE"
# Synthetic key in a mode-0700 directory. The API runs as UID 1000.
chmod 644 "$BOTCAMP_RELAY_SECRET_FILE"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=cn.test' \
  -addext 'subjectAltName=DNS:cn.test,DNS:us.test' \
  -keyout "$FIXTURES/site.key" -out "$FIXTURES/site.pem" 2>/dev/null
chmod 644 "$FIXTURES/site.pem"

# Keep the real route rules. Use an ephemeral local certificate and
# unique upstream aliases so Docker DNS cannot mix the two APIs.
awk '
  /email "/ { print "  auto_https off"; next }
  /^\{\$BOTCAMP_DOMAIN/ {
    print "https://{$BOTCAMP_DOMAIN} {"
    print "  tls /etc/caddy/site.pem /etc/caddy/site.key"
    next
  }
  { gsub(/api:4020/, "{$ORIGIN}:4020"); print }
' deploy/Caddyfile > "$FIXTURES/Caddyfile"

cat > "$FIXTURES/ci.yml" <<'COMPOSE'
services:
  api:
    image: botcamp-regions:ci
    environment:
      BOTCAMP_REGION_ADMISSION: open
      NODE_EXTRA_CA_CERTS: /etc/peer.pem
    volumes:
      - ${FIXTURES}/site.pem:/etc/peer.pem:ro
    networks:
      default:
        aliases: ["origin-${BOTCAMP_REGION}"]
      pair: {}
  worker:
    image: botcamp-regions:ci
  caddy:
    ports: !reset []
    environment:
      ORIGIN: origin-${BOTCAMP_REGION}
    volumes:
      - ${FIXTURES}/Caddyfile:/etc/caddy/Caddyfile:ro
      - ${FIXTURES}/site.pem:/etc/caddy/site.pem:ro
      - ${FIXTURES}/site.key:/etc/caddy/site.key:ro
    networks:
      default: {}
      pair:
        aliases: ["${BOTCAMP_DOMAIN}"]
networks:
  default:
    internal: true
  pair:
    external: true
    name: botcamp-ci-pair
COMPOSE

site() {
  export BOTCAMP_REGION="$1"
  export BOTCAMP_DOMAIN="$1.test"
  if [[ "$1" == cn ]]; then
    export BOTCAMP_PEER_URL=https://us.test
  else
    export BOTCAMP_PEER_URL=https://cn.test
  fi
}
stack() {
  docker compose -p "botcamp-$BOTCAMP_REGION" -f deploy/docker-compose.region.yml -f "$FIXTURES/ci.yml" "$@"
}
cleanup() {
  for region in cn us; do
    site "$region"
    stack down --volumes --timeout 5 || true
  done
  docker network rm botcamp-ci-pair || true
  rm -rf -- "$FIXTURES"
}
docker network create --internal botcamp-ci-pair
trap cleanup EXIT

# Every call authenticates at the user's home. Only the two published
# test cards are visible. Never print session or response contents.
probe() {
  stack exec -T -e TEST_PASSWORD api node --input-type=module - "$1" <<'JS'
import assert from 'node:assert/strict';
const mode = process.argv[2];
const region = process.env.BOTCAMP_REGION;
const peer = region === 'cn' ? 'us' : 'cn';
const handle = 'tester' + region;
const origin = 'https://' + region + '.test';
let session;
async function request(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (session) headers.authorization = 'Bearer ' + session;
  const res = await fetch(origin + path, {
    method: body ? 'POST' : 'GET', headers, redirect: 'error',
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  assert.ok(res.ok, path + ' HTTP ' + res.status);
  return res.json();
}
for (let i = 0; ; i++) {
  try { await request('/readyz'); break; }
  catch (error) {
    if (i >= 15) throw error;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
assert.equal((await request('/v1/regions/info')).region, region);
const auth = mode === 'publish' ? 'register' : 'login';
const user = await request('/v1/platform/auth/' + auth, {
  handle, display_name: handle, password: process.env.TEST_PASSWORD, home_region: region,
});
assert.equal(user.homeRegion, region);
assert.ok(user.globalId.startsWith(region + ':'));
assert.ok(user.session_token);
session = user.session_token;
const home = body => request('/v1/platform/region', body && { ...body, consentTo: peer });
const result = await home(mode === 'publish' ? { kind: 'publish', alias: handle, summary: 'synthetic' }
  : mode === 'invite' || mode === 'join' || mode === 'verify' ? { kind: 'search', query: 'tester' + peer }
  : undefined);
assert.equal(result.globalId, user.globalId);
assert.equal(result.region, region);
assert.equal(result.peerRegion, peer);
assert.equal(result.profile.alias, handle);
if (['invite', 'join', 'verify'].includes(mode)) {
  assert.equal(result.cards.length, 1);
  const [card] = result.cards;
  assert.ok(card.globalId.startsWith(peer + ':'));
  assert.deepEqual(Object.keys(card).sort(), ['alias', 'globalId', 'summary']);
  assert.equal(card.alias, 'tester' + peer);
  assert.equal(card.summary, 'synthetic');
}
async function waitFor(state, messages) {
  for (let i = 0; i < 60; i++) {
    const { projects } = await home();
    const room = projects[0];
    if (room?.state === state && room.messages.length >= messages &&
        room.messages.every(m => m.status === 'delivered')) {
      assert.equal(projects.length, 1);
      assert.equal(room.messages.length, messages);
      assert.ok(room.messages.every((m,i) => m.text === 'probe-' + i &&
        m.from === (i % 2 === (region === 'cn' ? 0 : 1) ? 'me' : 'peer')));
      return room.id;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw Error(region + ' timed out in ' + mode);
}
const send = (projectId, n) => home({ kind: 'message', projectId, text: 'probe-' + n, requestId: 'q-' + n });
if (mode === 'invite') {
  await home({ kind: 'invite', peerId: result.cards[0].globalId, title: 'test', requestId: 'invite' });
} else if (mode === 'join') {
  await home({ kind: 'join', projectId: await waitFor('invited', 0) });
} else if (mode === 'outbound') {
  await send(await waitFor('active', 0), 0);
} else if (mode === 'reply') {
  await send(await waitFor('active', 1), 1);
} else if (mode === 'received') {
  await waitFor('active', 2);
} else if (mode === 'offline') {
  const pending = await send(await waitFor('active', 2), 2);
  assert.equal(pending.projects[0].messages[2].status, 'pending');
} else if (mode === 'retry') {
  await send(result.projects[0].id, 2);
  await waitFor('active', 3);
} else if (mode === 'return') {
  await send(await waitFor('active', 3), 3);
} else if (mode === 'verify') {
  await waitFor('active', 4);
} else assert.equal(mode, 'publish');
console.log(region, mode, 'passed');
JS
}

start_site() {
  site "$1"
  stack up --no-build --pull never --detach --wait --wait-timeout 90
  stack ps --status running --services | grep -x worker
}
for region in cn us; do
  site "$region"
  docker compose -f deploy/docker-compose.region.yml config --quiet
  # Documentation-only address for the AWS overlay syntax check. The local
  # pair below uses an internal network and never connects to this address.
  BOTCAMP_PEER_IPV4=192.0.2.1 BOTCAMP_IMAGE=botcamp-regions:ci BOTCAMP_CADDY_IMAGE=caddy:2-alpine \
    docker compose -f deploy/docker-compose.region.yml -f deploy/aws/compose.yml config --quiet
  stack config --quiet
  start_site "$region"
  probe publish
done
site cn; probe invite
site us; probe join
site cn; probe outbound
site us; probe reply
site cn; probe received
# Queue a send while the peer is down, restart both processes, and repeat
# the request ID to verify persistence and deduplication together.
site us; stack stop --timeout 10
site cn; probe offline
stack stop --timeout 10
start_site us
start_site cn
probe retry
site us; probe return
for region in cn us; do
  site "$region"
  probe verify
  stack exec -T api node services/api/dist/cli.js region-probe
  bash deploy/backup-region.sh --capacity
  bash deploy/backup-region.sh
  snapshots=("$BOTCAMP_REGION_BACKUP_ROOT/$region/"*)
  [[ ${#snapshots[@]} == 1 && -s "${snapshots[0]}/botcamp.sqlite" ]]
  BOTCAMP_IMAGE=botcamp-regions:ci bash deploy/backup-region.sh --verify-offline "${snapshots[0]}"
  python3 deploy/aws/reconcile.py export "${snapshots[0]}" >"$FIXTURES/$region.json"
  if [[ ${1:-} == --postgres ]]; then
    node deploy/aws/postgres/rehearse.mjs --backup "${snapshots[0]}" \
      --region "$region" --peer "$BOTCAMP_PEER_URL" --protocol v2
  fi
done
python3 deploy/aws/reconcile.py verify "$FIXTURES/cn.json" "$FIXTURES/us.json" | python3 -c '
import json, sys
result = json.load(sys.stdin)
print(json.dumps(result))
if not result.get("ok") or result["protocol"] != 2 or result["cn_to_us"] != 3 or result["us_to_cn"] != 3:
    sys.exit(1)
'
