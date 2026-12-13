#!/bin/sh
# PostgreSQL's official entrypoint runs this once on an empty data volume.
set -eu
: "${POSTGRES_USER:?}" "${POSTGRES_DB:?}"
BOTCAMP_INIT_PASSWORD=$(cat "${BOTCAMP_APP_PASSWORD_FILE:-/run/secrets/pg_app}")
case "$BOTCAMP_INIT_PASSWORD" in
  *[!a-f0-9]*|"") echo 'Expected a random hex application password' >&2; exit 1 ;;
esac
if [ "${#BOTCAMP_INIT_PASSWORD}" -ne 64 ] || [ "$BOTCAMP_INIT_PASSWORD" = "${POSTGRES_PASSWORD:-}" ]; then
  echo 'Use a separate 32-byte random application password' >&2
  exit 1
fi
export BOTCAMP_INIT_PASSWORD
psql --no-psqlrc --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password BOTCAMP_INIT_PASSWORD
BEGIN;
SET LOCAL password_encryption = 'scram-sha-256';
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE botcamp_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
  PASSWORD :'app_password';
GRANT CONNECT, TEMPORARY ON DATABASE :"DBNAME" TO botcamp_app;
GRANT USAGE ON SCHEMA public TO botcamp_app;
CREATE SCHEMA botcamp AUTHORIZATION botcamp_app;
ALTER ROLE botcamp_app IN DATABASE :"DBNAME" SET search_path = botcamp, public;
COMMIT;
SQL
unset BOTCAMP_INIT_PASSWORD
