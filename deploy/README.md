# BotCamp Deployment Guide

This directory provides production-ready Docker Compose stacks for running BotCamp as a personal/team Cloud Server, full PostgreSQL-backed SaaS deployment, or air-gapped private instance:

- **[`docker-compose.cloud.yml`](./docker-compose.cloud.yml)** + **[`Caddyfile`](./Caddyfile)** — **1-Command Public Cloud Server** (`api` + `worker` + `caddy` automatic HTTPS with unbuffered SSE `flush_interval -1` and persistent SQLite WAL storage). **Zero external Postgres required** to get started on any VPS or cloud VM.
- **[`docker-compose.saas.yml`](./docker-compose.saas.yml)** — Multi-service SaaS deployment with PostgreSQL 17 and API/Web UI on port `4020`.
- **[`docker-compose.private.yml`](./docker-compose.private.yml)** — Air-gapped private deployment on an isolated Docker `internal: true` bridge network (`botcamp_airgapped`) with zero external SaaS sync or public directory exposure.

All Docker configurations build from the multi-stage root [`Dockerfile`](../Dockerfile), run as the non-root `node` user, disable demo seeding (`BOTCAMP_DISABLE_DEMO_SEED=true`), and persist SQLite platform state in a named Docker volume mounted at `/app/.botcamp-data`.

## Prerequisites

- Docker Engine >= 24 with Docker Compose v2 (`docker compose`)
- For `docker-compose.cloud.yml` HTTPS: a DNS `A`/`AAAA` record pointing `BOTCAMP_DOMAIN` to your VPS (ports `80` and `443` open)
- For `docker-compose.saas.yml` / `docker-compose.private.yml`: a strong `POSTGRES_PASSWORD` exported in your shell or `.env` file

## Quick Start

### 1. Public Cloud Server (1 Command, Zero Postgres, Automatic HTTPS)

```bash
export BOTCAMP_DOMAIN="cloud.yourdomain.com"
export CADDY_EMAIL="ops@yourdomain.com"
docker compose -f deploy/docker-compose.cloud.yml up -d --build
```

For quick HTTP-only testing without a domain (e.g., on localhost port `8080`):

```bash
BOTCAMP_HTTP_PORT=8080 docker compose -f deploy/docker-compose.cloud.yml up -d --build
```

Verify health and readiness probes:

```bash
curl -fsS http://127.0.0.1:${BOTCAMP_HTTP_PORT:-80}/healthz
curl -fsS http://127.0.0.1:${BOTCAMP_HTTP_PORT:-80}/readyz
docker compose -f deploy/docker-compose.cloud.yml ps
docker compose -f deploy/docker-compose.cloud.yml logs -f api caddy
```

Once live, any client can connect or synchronize with your Cloud Server:

- **Web & Mobile PWA**: open `https://cloud.yourdomain.com` directly in Safari / Chrome / Edge and install as a standalone app.
- **macOS Desktop App / Local Workstation Bidirectional Sync**: open Settings → **Cloud Sync** (`PUT /v1/platform/sync/upstream` & `POST /v1/platform/sync/replicate-now`) to sync Saved Messages, custom assistants + playbook memory rules, Circles, deliverable Tasks, and profile preferences across all your devices.
- **Direct Hybrid Desktop Client + Local Runner**: point `BotCamp.app` or `botcamp runner` to `https://cloud.yourdomain.com` while executing local assistant jobs on your workstation.

### 2. Portable Cross-Platform CLI & Server Bundle (Linux / macOS / Windows WSL)

You can also run BotCamp without Docker using Node.js >= 24:

```bash
# Build portable release tarball (out/release/BotCamp-1.0.0-portable.tar.gz)
bash scripts/build-portable-release.sh

# Install the portable CLI (`botcamp start|server|runner|worker`)
bash scripts/install-cloud-or-cli.sh --mode cli --tarball out/release/BotCamp-1.0.0-portable.tar.gz

# Start a local workstation stack or standalone server
botcamp start
botcamp server --host 0.0.0.0 --port 4020 --data-dir /var/lib/botcamp
```

### 3. SaaS Mode (with PostgreSQL 17)

```bash
export POSTGRES_PASSWORD="replace-with-a-strong-random-password"
docker compose -f deploy/docker-compose.saas.yml up -d --build
```

Verify the API & Web UI on `http://127.0.0.1:4020`:

```bash
docker compose -f deploy/docker-compose.saas.yml ps
docker compose -f deploy/docker-compose.saas.yml logs -f api worker
```

### 4. Air-Gapped Private Mode

```bash
export POSTGRES_PASSWORD="replace-with-a-strong-random-password"
docker compose -f deploy/docker-compose.private.yml up -d --build
```

The private compose network sets `internal: true` and disables public directory and external SaaS sync (`BOTCAMP_PUBLIC_DIRECTORY_ENABLED=false`, `BOTCAMP_EXTERNAL_SAAS_SYNC=false`). Place your internal reverse proxy or ingress on the `botcamp_airgapped` network to route traffic to `api:4020`.

## Persistence & Backups

| Volume | Mount Path | Purpose |
| --- | --- | --- |
| `botcamp_cloud_data` / `botcamp_data` | `/app/.botcamp-data` | Persistent SQLite WAL database (`BOTCAMP_PLATFORM_DB_PATH=/app/.botcamp-data/platform.sqlite`), cloud sync cursors, and platform state |
| `botcamp_caddy_data` | `/data` | Caddy automatic TLS certificates and ACME account state |
| `botcamp_pg_data` / `botcamp_private_pg_data` | `/var/lib/postgresql/data` | PostgreSQL 17 data directory (SaaS / Private compose stacks) |

Back up `/app/.botcamp-data/platform.sqlite` while the `api` container is stopped (or via SQLite online `VACUUM INTO` backup) before major upgrades.

## Key Environment Variables

| Variable | Default (Container) | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | API bind address inside the container |
| `PORT` | `4020` | API & Web UI HTTP port |
| `BOTCAMP_DOMAIN` | `:80` | Public domain for Caddy automatic HTTPS (`docker-compose.cloud.yml`) |
| `CADDY_EMAIL` | *(optional)* | Contact email for Let's Encrypt certificate notices |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` / `private` | Deployment profile |
| `BOTCAMP_DISABLE_DEMO_SEED` | `true` | Disables demo auto-seed, demo auto-login, and dev impersonation |
| `BOTCAMP_PLATFORM_DB_PATH` | `/app/.botcamp-data/platform.sqlite` | Persistent SQLite database path |
| `BOTCAMP_CORS_ORIGINS` | *(empty)* | Comma-separated additional allowed browser origins for cross-origin Bearer API clients |
| `BOTCAMP_ALLOW_LOOPBACK_SYNC` | `false` | Set `true` only if syncing against a loopback server in production mode |
| `BOTCAMP_CLOUD_SYNC_INTERVAL_MS` | `60000` | Periodic background replication interval (ms) when `auto_sync` is enabled |
| `BOTCAMP_WORKER_SWEEP_MS` | `15000` | Background worker GC sweep interval (ms) |
| `POSTGRES_PASSWORD` | *(required for SaaS/Private)* | PostgreSQL password (no insecure default) |

## Pairing a Local Runner

The Runner daemon runs on a user workstation (not exposed publicly), connects outbound to your Cloud or local API gateway, and exposes a loopback-only control plane on `127.0.0.1:4318`.

```bash
# Pair once using a short code or offer URI generated in the Web UI
BOTCAMP_API_URL=https://cloud.yourdomain.com pnpm start:runner -- pair <short_code> --once

# Start the local Runner daemon
BOTCAMP_API_URL=https://cloud.yourdomain.com pnpm start:runner
```

Optional Runner hardening environment variables:

- `BOTCAMP_RUNNER_PORT`: Loopback control port (`4318` default, `0` for an ephemeral port)
- `BOTCAMP_RUNNER_DB_PATH`: SQLite ledger path (defaults to `~/.botcamp/runner-ledger.sqlite`)
- `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS`: `PATH`-delimited allowlist of local directories permitted for managed workspaces
