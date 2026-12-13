#!/usr/bin/env bash
# No externally supplied database address. Never reuse an existing data dir.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ ${EUID} == 0 ]]; then echo 'Run as an ordinary user' >&2; exit 1; fi
for name in initdb pg_ctl psql node pnpm; do command -v "$name" >/dev/null; done
[[ $(initdb --version) == *' 17.'* ]] || { echo 'PostgreSQL 17 binaries required' >&2; exit 1; }
case "${1:-all}" in all|replicas|storage|replay|bench|migration|browser) mode=${1:-all};; *) echo 'Expected all, replicas, storage, replay, bench, migration or browser' >&2; exit 2;; esac

root=$(mktemp -d /tmp/bc-qa17-XXXXXXXX)
cleanup(){
  if [[ -e $root/db/postmaster.pid ]]; then
    pg_ctl -D "$root/db" -m fast -w stop >/dev/null || { echo "Retained $root" >&2; return 1; }
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
unset PGOPTIONS PGSERVICE PGSERVICEFILE PGPASSFILE PGPASSWORD PGSSLMODE PGHOSTADDR
unset BOTCAMP_POSTGRES_URL BOTCAMP_STORAGE_DRIVER BOTCAMP_PLATFORM_DB_PATH BOTCAMP_REDIS_URL
unset BOTCAMP_OBJECT_STORE BOTCAMP_POSTGRES_SCHEMA BOTCAMP_PG_BLOB_DIR BOTCAMP_PG_TEST_DIAGNOSTICS
export PGHOST=$root PGPORT=55439 PGUSER=bc_test_admin PGDATABASE=postgres
initdb -D "$root/db" --username="$PGUSER" --encoding=UTF8 --locale=C.UTF-8 \
  --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$root/db" -l "$root/db.log" -o "-h '' -k $root -p $PGPORT" -w start >/dev/null
psql -X -v ON_ERROR_STOP=1 <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE bc_runtime LOGIN NOSUPERUSER NOBYPASSRLS;
GRANT CREATE ON DATABASE postgres TO bc_runtime;
SELECT version();
SELECT 'CREATE EXTENSION vector WITH SCHEMA public' WHERE EXISTS
  (SELECT 1 FROM pg_available_extensions WHERE name='vector') \gexec
SELECT extversion FROM pg_extension WHERE extname='vector';
SQL
export BOTCAMP_PG_APP_URL="postgresql://bc_runtime@localhost:$PGPORT/postgres?host=$root"
export BOTCAMP_TEST_POSTGRES_URL="$BOTCAMP_PG_APP_URL"
if command -v redis-server >/dev/null; then export BOTCAMP_TEST_REDIS_SERVER="${BOTCAMP_TEST_REDIS_SERVER:-$(command -v redis-server)}"; fi

if [[ $mode == storage || $mode == all ]]; then
  pnpm exec vitest run tests/pg-*.test.ts tests/postgres-*.test.ts --maxWorkers=2 --testTimeout=90000 --hookTimeout=120000
fi
if [[ $mode == replicas || $mode == all ]]; then node docs/qa/postgres-replicas.mjs; fi
if [[ $mode == migration || $mode == all ]]; then node docs/qa/postgres-migration.mjs; fi
if [[ $mode == replay || $mode == all ]]; then pnpm exec vitest run -c vitest.postgres.config.ts; fi
if [[ $mode == bench ]]; then
  node docs/qa/botrank-http-bench.mjs --postgres
  node docs/qa/botrank-http-bench.mjs
fi
if [[ $mode == browser ]]; then
  node docs/qa/v55-user-journeys.mjs --postgres
  for name in botrank-web circles-web ui-consistency; do python3 "docs/qa/$name.py" --postgres; done
fi
