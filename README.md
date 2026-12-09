# BotCamp

BotCamp is a human-in-the-loop AI collaboration, task review, circles distribution, and controlled local execution platform built on Node.js 24.

## Direct Download & Install (macOS Desktop `.dmg`)

End users do **not** need to install Node.js, pnpm, or command-line tools. The macOS desktop installer bundles a standalone runtime alongside the native `BotCamp.app` launcher:

1. Download the latest **`BotCamp-1.0.0-macos-arm64.dmg`** from [**GitHub Releases**](https://github.com/LookJohnny/botcamp/releases/latest).
2. Open the `.dmg` disk image and drag **`BotCamp.app`** into **`Applications`**.
3. Launch **`BotCamp.app`**.
   - *First-open tip for unsigned open-source macOS builds*: if macOS Gatekeeper prompts on first launch, right-click `BotCamp.app` -> **Open** (or run `xattr -cr /Applications/BotCamp.app` once in Terminal).
   - Local workspace data is stored in `~/Library/Application Support/BotCamp/`.

To build the standalone `.dmg` installer locally from source on macOS:

```bash
pnpm package:macos
# Output: out/release/BotCamp-1.0.0-macos-arm64.dmg
```

## Architecture

| Workspace | Path | Role |
| --- | --- | --- |
| `@botcamp/api` | `services/api` | Modular monolith HTTP/SSE API gateway & SQLite platform store (default port `4020`), serving the Web UI |
| `@botcamp/web` | `apps/web` | React + Vite Web client (Messages, Plaza, Pending review workbench, Living Loft 3D Studio, Settings) |
| `@botcamp/runner` | `apps/runner` | Local workstation execution daemon with SQLite ledger, managed isolated workspaces, secret filtering, and loopback control plane (default `127.0.0.1:4318`) |
| `@botcamp/worker` | `services/worker` | Background worker service (idempotent Outbox/Inbox dispatcher & staging TTL garbage collector) |
| `@botcamp/*` | `packages/*` | Shared contracts, policy engine, OAR host wrapper, agent adapters, provider clients, sync, content, and task core |

## Prerequisites

- **Node.js** >= 24.0.0 (uses built-in `node:sqlite`)
- **pnpm** >= 9.0.0 (repo targets `pnpm@10.34.9`)

## Quick Start (Local Development)

1. Install dependencies and build all workspaces:

```bash
pnpm install --frozen-lockfile
pnpm build
```

2. Start the API gateway and Web UI (`http://127.0.0.1:4020`):

```bash
pnpm start:api
```

3. (Optional) Start the background worker:

```bash
pnpm start:worker
```

4. (Optional) Pair and start the local Runner daemon (loopback control plane on `http://127.0.0.1:4318`):

```bash
# Pair with a short code or offer URI generated in Settings -> Runner
pnpm start:runner -- pair <short_code> --once

# Run the Runner daemon
pnpm start:runner
```

All three CLIs support `--help` / `-h` to print usage and environment options without starting background loops or binding ports.

## Key Environment Variables

### API Service (`services/api`)

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP listen host |
| `PORT` | `4020` | HTTP listen port |
| `BOTCAMP_PLATFORM_DB_PATH` | `.botcamp-data/platform.sqlite` | SQLite database file path (`:memory:` supported for tests) |
| `BOTCAMP_DISABLE_DEMO_SEED` | `false` in dev, `true` in Docker | Fail-closed production mode (disables demo seed, auto-login, and dev impersonation) |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` | `saas` or `private` |

### Local Runner (`apps/runner`)

| Variable | Default | Description |
| --- | --- | --- |
| `BOTCAMP_API_URL` | `http://127.0.0.1:4020` | Upstream BotCamp API gateway URL |
| `BOTCAMP_RUNNER_PORT` | `4318` | Loopback control plane port (`0` selects an ephemeral port) |
| `BOTCAMP_RUNNER_DB_PATH` | `~/.botcamp/runner-ledger.sqlite` | Persistent Runner SQLite ledger path (`:memory:` supported) |
| `BOTCAMP_RUNNER_PAIR_FILE` | `~/.botcamp-runner-device.json` | Saved device credential file (`0o600`) |
| `BOTCAMP_RUNNER_SOURCE_DIR` | *(none)* | Optional default source project directory |
| `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS` | *(none)* | Optional `PATH`-delimited allowlist of permitted local source roots |
| `BOTCAMP_RUNNER_WORKSPACES_DIR` | `$TMPDIR/botcamp-runner-workspaces` | Isolated attempt workspaces directory |
| `BOTCAMP_OAR_ORIENT_DEPTH` | `local` | Initial runtime probe depth (`local` or `account`) |

### Background Worker (`services/worker`)

| Variable | Default | Description |
| --- | --- | --- |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` | `saas` or `private` |
| `BOTCAMP_WORKER_SWEEP_MS` | `15000` | GC sweep interval in milliseconds |

## Container Deployment

See [`deploy/README.md`](./deploy/README.md) for SaaS (`deploy/docker-compose.saas.yml`) and air-gapped private (`deploy/docker-compose.private.yml`) Docker Compose instructions.

```bash
export POSTGRES_PASSWORD="replace-with-a-strong-random-password"
docker compose -f deploy/docker-compose.saas.yml up -d --build
```

## Verification & Quality Gates

```bash
pnpm typecheck          # TypeScript check across all workspaces
pnpm lint               # ESLint across the repository
pnpm test               # Vitest test suite
pnpm verify:clean-room  # License, manifest, and permission-guard verification
pnpm check              # Full verification pipeline (clean-room + typecheck + lint + build + test)
```
