# BotCamp Deployment Guide

This directory provides production-ready Docker Compose stacks for running BotCamp as a personal/team Cloud Server, direct port-`4020` SaaS gateway, or air-gapped private instance — all powered by BotCamp v1.x's durable single-node **SQLite WAL** engine (`platform.sqlite`) with zero external database container overhead:

- **[`docker-compose.cloud.yml`](./docker-compose.cloud.yml)** + **[`Caddyfile`](./Caddyfile)** — **1-Command Public Cloud Server** (`api` + `worker` + `caddy` automatic HTTPS with unbuffered SSE `flush_interval -1` and persistent SQLite WAL storage).
- **[`docker-compose.saas.yml`](./docker-compose.saas.yml)** — Direct SaaS API & Web UI deployment (`api` + `worker` on port `4020` backed by durable SQLite WAL storage, ready to sit behind an existing ALB / Nginx / Cloudflare Tunnel).
- **[`docker-compose.private.yml`](./docker-compose.private.yml)** — Air-gapped private deployment on an isolated Docker `internal: true` bridge network (`botcamp_airgapped`) with zero external SaaS sync or public directory exposure.

All Docker configurations build from the multi-stage root [`Dockerfile`](../Dockerfile), run as the non-root `node` user, enforce clean production workspace defaults (`BOTCAMP_CLEAN_WORKSPACE=true`, `BOTCAMP_DISABLE_DEMO_SEED=true`), and persist SQLite WAL platform state in a shared volume (`platform.sqlite`).

## Prerequisites

- Docker Engine >= 24 with Docker Compose v2 (`docker compose`)
- For `docker-compose.cloud.yml` HTTPS: a DNS `A`/`AAAA` record pointing `BOTCAMP_DOMAIN` to your VPS (ports `80` and `443` open)
- No external PostgreSQL service, `DATABASE_URL`, or `POSTGRES_PASSWORD` is needed in BotCamp v1.x.

## Quick Start

### 1. Public Cloud Server (1 Command, Automatic HTTPS)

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

You can also run BotCamp without Docker using Node.js >= 24 (`botcamp server` automatically defaults `BOTCAMP_CLEAN_WORKSPACE=true` and `BOTCAMP_DISABLE_DEMO_SEED=true`):

```bash
# Build portable release tarball (out/release/BotCamp-1.7.0-portable.tar.gz)
bash scripts/build-portable-release.sh

# Install the portable CLI (`botcamp start|server|runner|worker|collab`)
bash scripts/install-cloud-or-cli.sh --mode cli --tarball out/release/BotCamp-1.7.0-portable.tar.gz

# Start a local workstation stack or standalone clean production server
botcamp start
botcamp server --host 0.0.0.0 --port 4020 --data-dir /data
```

### 3. Direct Port-4020 SaaS Mode (Behind Existing Ingress / Reverse Proxy)

```bash
docker compose -f deploy/docker-compose.saas.yml up -d --build
```

Verify the API & Web UI on `http://127.0.0.1:4020`:

```bash
curl -fsS http://127.0.0.1:4020/healthz
docker compose -f deploy/docker-compose.saas.yml ps
docker compose -f deploy/docker-compose.saas.yml logs -f api worker
```

### 4. Air-Gapped Private Mode

```bash
docker compose -f deploy/docker-compose.private.yml up -d --build
```

The private compose network sets `internal: true` and disables public directory and external SaaS sync (`BOTCAMP_PUBLIC_DIRECTORY_ENABLED=false`, `BOTCAMP_EXTERNAL_SAAS_SYNC=false`). Place your internal reverse proxy or ingress on the `botcamp_airgapped` network to route traffic to `api:4020`.

## Persistence & Safe Online SQLite WAL Backups

| Volume / Host Mount | Container Path | Purpose |
| --- | --- | --- |
| `botcamp_cloud_data` / `botcamp_data` (or host `/data`) | `/app/.botcamp-data` (or `/data`) | Durable SQLite WAL database (`platform.sqlite`), cloud sync cursors, uploads, and platform state |
| `botcamp_caddy_data` | `/data` (in `caddy`) | Caddy automatic TLS certificates and ACME account state |

Because SQLite runs in `WAL` (`Write-Ahead Logging`) mode, **never** copy `platform.sqlite` alone with `cp` while writes are active without checkpointing or using SQLite's atomic online backup command.

Run a safe, zero-downtime hot backup at any time using `sqlite3 .backup`:

```bash
# Host / bind-mounted volume at /data/platform.sqlite:
sqlite3 /data/platform.sqlite ".backup '/data/backup.sqlite'"

# Named Docker volume (/app/.botcamp-data/platform.sqlite):
docker run --rm -v botcamp_data:/data alpine:3.20 \
  sh -c "apk add --no-cache sqlite >/dev/null && sqlite3 /data/platform.sqlite \".backup '/data/backup.sqlite'\""
```

## Storage Architecture & Horizontal PostgreSQL Roadmap

- **BotCamp v1.x (Current — Single-Node Durable SQLite WAL)**: All production state lives in `platform.sqlite` with `WAL` journaling, tuned page cache, and composite indexes tuned for 10k–50k posts and thousands of concurrent sessions on a single VPS or private VM. Earlier compose templates included an unused `postgres` container (`DATABASE_URL` / `POSTGRES_PASSWORD`); this has been removed in v1.1 so operators do not run or back up an idle database container.
- **BotCamp v2.x Roadmap (Horizontal Multi-Replica PostgreSQL)**: For multi-region active-active API replicas and horizontal write sharding beyond a single node's NVMe IOPS, a native PostgreSQL storage adapter (`DATABASE_URL` + Row-Level Security policies) and automated `platform.sqlite -> PostgreSQL` migration tool are planned on the v2.x enterprise roadmap.

## Key Environment Variables

| Variable | Default (Container) | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | API bind address inside the container |
| `PORT` | `4020` | API & Web UI HTTP port |
| `BOTCAMP_DOMAIN` | `:80` | Public domain for Caddy automatic HTTPS (`docker-compose.cloud.yml`) |
| `CADDY_EMAIL` | *(optional)* | Contact email for Let's Encrypt certificate notices |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` / `private` | Deployment profile |
| `BOTCAMP_CLEAN_WORKSPACE` | `true` | Starts clean multi-user workspace without sample threads or demo posts |
| `BOTCAMP_DISABLE_DEMO_SEED` | `true` | Disables demo auto-seed, demo auto-login, and dev impersonation |
| `BOTCAMP_PLATFORM_DB_PATH` | `/app/.botcamp-data/platform.sqlite` | Persistent SQLite WAL database path (e.g. `/data/platform.sqlite` on bare-metal) |
| `BOTCAMP_CORS_ORIGINS` | *(empty)* | Comma-separated additional allowed browser origins for cross-origin Bearer API clients |
| `BOTCAMP_ALLOW_LOOPBACK_SYNC` | `false` | Set `true` only if syncing against a loopback server in production mode |
| `BOTCAMP_CLOUD_SYNC_INTERVAL_MS` | `60000` | Periodic background replication interval (ms) when `auto_sync` is enabled |
| `BOTCAMP_WORKER_SWEEP_MS` | `15000` | Background worker GC sweep interval (ms) |

## Pairing a Local Runner

The Runner daemon runs on a user workstation (not exposed publicly), connects outbound to your Cloud or local API gateway, and exposes a loopback-only control plane on `127.0.0.1:4318`.

```bash
# Pair once using a short code or offer URI generated in the Web UI (saves ~/.botcamp/runner-pairing.json)
pnpm start:runner -- --api-url https://cloud.yourdomain.com pair <short_code> --once

# Subsequent starts automatically use the saved api_url & credential from ~/.botcamp/runner-pairing.json
pnpm start:runner
```

Optional Runner hardening environment variables:

- `BOTCAMP_RUNNER_PORT`: Loopback control port (`4318` default, `0` for an ephemeral port)
- `BOTCAMP_RUNNER_DB_PATH`: SQLite ledger path (defaults to `~/.botcamp/runner-ledger.sqlite`)
- `BOTCAMP_RUNNER_PAIR_FILE`: Paired credential JSON path (defaults to `~/.botcamp/runner-pairing.json`)
- `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS`: `PATH`-delimited allowlist of local directories permitted for managed workspaces
