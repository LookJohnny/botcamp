-- psql 17 -X -f init-rds.sql, once, as the owner of a new dedicated botcamp DB.
-- Use a private, verified TLS session. \password computes the SCRAM verifier
-- locally. Supply the same random 64-hex password twice, never as a CLI arg.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'botcamp' OR current_setting('server_version_num')::int / 10000 <> 17
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT EXISTS (SELECT FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl)
    OR EXISTS (SELECT FROM pg_namespace WHERE nspname = 'botcamp')
    OR EXISTS (SELECT FROM pg_roles WHERE rolname = 'botcamp_app')
  THEN
    RAISE EXCEPTION 'Expected a new PostgreSQL 17 botcamp database over TLS';
  END IF;
END $$;
SET LOCAL password_encryption = 'scram-sha-256';
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
REVOKE ALL ON DATABASE botcamp FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE botcamp_app LOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
\password botcamp_app
GRANT CONNECT, TEMPORARY ON DATABASE botcamp TO botcamp_app;
GRANT USAGE ON SCHEMA public TO botcamp_app;
-- Import uses CREATE SCHEMA exclusively and refuses any existing target.
-- During a stopped migration, revoke this temporary grant before startup.
\if :{?prepare_import}
\else
  \set prepare_import false
\endif
\if :prepare_import
  GRANT CREATE ON DATABASE botcamp TO botcamp_app;
\else
  -- A non-superuser database owner needs SET while assigning ownership.
  GRANT botcamp_app TO CURRENT_USER WITH SET TRUE;
  CREATE SCHEMA botcamp AUTHORIZATION botcamp_app;
  REVOKE botcamp_app FROM CURRENT_USER;
\endif
ALTER ROLE botcamp_app IN DATABASE botcamp SET search_path = botcamp, public;
COMMIT;
