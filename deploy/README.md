# BotCamp Deployment Guide

This directory contains dual-mode Docker Compose baselines for running BotCamp in production:

- **[`docker-compose.saas.yml`](./docker-compose.saas.yml)** — Public/team SaaS deployment exposing the API & Web UI on port `4020`.
- **[`docker-compose.private.yml`](./docker-compose.private.yml)** — Air-gapped private deployment on an isolated Docker `internal: true` bridge network (`botcamp_airgapped`) with zero external SaaS sync or public directory exposure.

Both configurations build from the multi-stage root [`Dockerfile`](../Dockerfile), run as the non-root `node` user, disable demo seeding (`BOTCAMP_DISABLE_DEMO_SEED=true`), and persist SQLite platform state in a named Docker volume mounted at `/app/.botcamp-data`.

## Prerequisites

- Docker Engine >= 24 with Docker Compose v2 (`docker compose`)
- A strong `POSTGRES_PASSWORD` value exported in your shell or `.env` file (both compose files fail fast if `POSTGRES_PASSWORD` is unset)

## Quick Start

### 1. SaaS Mode

```bash
export POSTGRES_PASSWORD="replace-with-a-strong-random-password"
docker compose -f deploy/docker-compose.saas.yml up -d --build
```

Verify the API & Web UI on `http://127.0.0.1:4020`:

```bash
docker compose -f deploy/docker-compose.saas.yml ps
docker compose -f deploy/docker-compose.saas.yml logs -f api worker
```

### 2. Air-Gapped Private Mode

```bash
export POSTGRES_PASSWORD="replace-with-a-strong-random-password"
docker compose -f deploy/docker-compose.private.yml up -d --build
```

The private compose network sets `internal: true` and disables public directory and external SaaS sync (`BOTCAMP_PUBLIC_DIRECTORY_ENABLED=false`, `BOTCAMP_EXTERNAL_SAAS_SYNC=false`). Place your internal reverse proxy or ingress on the `botcamp_airgapped` network to route traffic to `api:4020`.

## Persistence & Backups

| Volume | Mount Path | Purpose |
| --- | --- | --- |
| `botcamp_data` | `/app/.botcamp-data` | Persistent SQLite database (`BOTCAMP_PLATFORM_DB_PATH=/app/.botcamp-data/platform.sqlite`) and WAL state |
| `botcamp_pg_data` / `botcamp_private_pg_data` | `/var/lib/postgresql/data` | PostgreSQL 17 data directory |

Back up `/app/.botcamp-data/platform.sqlite` while the `api` container is stopped (or via SQLite online backup) before major upgrades.

## Key Environment Variables

| Variable | Default (Container) | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | API bind address inside the container |
| `PORT` | `4020` | API & Web UI HTTP port |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` / `private` | Deployment profile |
| `BOTCAMP_DISABLE_DEMO_SEED` | `true` | Disables demo auto-seed, demo auto-login, and dev impersonation |
| `BOTCAMP_PLATFORM_DB_PATH` | `/app/.botcamp-data/platform.sqlite` | Persistent SQLite database path |
| `BOTCAMP_WORKER_SWEEP_MS` | `15000` | Background worker GC sweep interval (ms) |
| `POSTGRES_PASSWORD` | *(required)* | PostgreSQL password (no insecure default) |

## Pairing a Local Runner

The Runner daemon runs on a user workstation (not exposed publicly), connects outbound to the API gateway (`4020`), and exposes a loopback-only control plane on `127.0.0.1:4318`.

```bash
# Pair once using a short code or offer URI generated in the Web UI
BOTCAMP_API_URL=http://127.0.0.1:4020 pnpm start:runner -- pair <short_code> --once

# Start the local Runner daemon
BOTCAMP_API_URL=http://127.0.0.1:4020 pnpm start:runner
```

Optional Runner hardening environment variables:

- `BOTCAMP_RUNNER_PORT`: Loopback control port (`4318` default, `0` for an ephemeral port)
- `BOTCAMP_RUNNER_DB_PATH`: SQLite ledger path (defaults to `~/.botcamp/runner-ledger.sqlite`)
- `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS`: `PATH`-delimited allowlist of local directories permitted for managed workspaces
