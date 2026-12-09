# BotCamp

BotCamp is a human-in-the-loop AI collaboration, deliverable review, circles distribution, multi-device cloud sync, and controlled local execution platform built on Node.js 24.

---

## 1. macOS Desktop App (`.dmg` Drag-to-Applications)

End users do **not** need to install Node.js, pnpm, or command-line tools. The native macOS desktop installer (`BotCamp.app`) bundles an embedded Node.js 24 runtime, Web client, local SQLite workspace gateway, background worker, and local workstation Runner:

1. Download **`BotCamp-1.0.0-macos-arm64.dmg`** from [**GitHub Releases**](https://github.com/LookJohnny/botcamp/releases/latest).
2. Double-click the `.dmg` to open the dark drag-to-install window and drag **`BotCamp.app`** onto **`Applications`**.
3. Launch **`BotCamp.app`** from `Applications`.
   - *First-open tip for unsigned open-source macOS builds*: if macOS prompts on first launch, right-click (or Control-click) **`BotCamp`** in `Applications` and select **Open** (`打开`), or run `xattr -cr /Applications/BotCamp.app` once in Terminal.
   - Local data, logs, and desktop configuration live in `~/Library/Application Support/BotCamp/`.

### Hybrid Cloud Server + Local Workstation Modes (`⌘⇧K`)

`BotCamp.app` operates as both an offline-first standalone workstation and a connected Cloud Desktop client. Open **`BotCamp → 连接云端服务器 / 多端同步…`** (`⌘⇧K`) from the macOS menu bar at any time:

- **Local Standalone Mode (`当前模式：本机独立工作区`, default)**: Runs the embedded `api` + `worker` + `runner` stack locally on `127.0.0.1`. Works completely offline and also supports **bidirectional incremental cloud sync** (`/v1/platform/sync/*`) via **Settings → 云端同步与服务器** inside the workspace UI.
- **Hybrid Cloud Server Mode (`当前模式：云端服务器 (<host>)`)**: Connects the native `WKWebView` directly to your team or personal BotCamp Cloud Server (`https://...`) for live multi-user SSE sync, **while keeping the embedded local `Runner` running on your Mac** (`BOTCAMP_API_URL=<remoteServerURL>`) so your Cloud account can pair with and dispatch controlled local tasks to your Mac's local assistants.

To build and self-test the styled `.dmg` locally from source on macOS:

```bash
pnpm package:macos
# Outputs:
#   out/release/BotCamp-1.0.0-macos-arm64.dmg
#   out/release/dmg-installer-mockup.png
#   out/release/SHA256SUMS.txt
```

---

## 2. Client-Server & Multi-Platform Cloud Sync Architecture

BotCamp is engineered around a unified **Client-Server + Edge Runner** architecture supporting macOS Desktop, Linux/WSL CLI, Web browsers, and installable Mobile/Tablet PWAs:

```text
                ┌────────────────────────────────────────────────────┐
                │          BotCamp Cloud Server (Docker / VPS)       │
                │  Caddy Automatic HTTPS + SSE  ·  @botcamp/api      │
                │  @botcamp/worker  ·  SQLite / Sync Engine (/sync)  │
                └─────────▲──────────────────▲──────────────────▲────┘
                          │                  │                  │
     Bidirectional Delta  │   Live HTTPS +   │   Live HTTPS +   │
    Sync (/v1/platform/   │   SSE + Paired   │   SSE + Cookie/  │
      sync/pull & push)   │   Local Runner   │   Bearer Auth    │
                          ▼                  ▼                  ▼
              ┌───────────────────┐ ┌─────────────────┐ ┌──────────────────┐
              │ BotCamp.app Local │ │ BotCamp.app     │ │ Web Browser &    │
              │ Workstation Mode  │ │ Cloud Mode (⌘⇧K)│ │ Mobile / iPadOS  │
              │ (Offline-capable) │ │ + Mac Runner    │ │ Installable PWA  │
              └───────────────────┘ └─────────────────┘ └──────────────────┘
```

### Multi-Platform Sync Capabilities

1. **One-Command Cloud Server Deployment (`deploy/docker-compose.cloud.yml`)**:
   Deploy a self-hosted multi-device BotCamp Cloud Server with automatic HTTPS (via Caddy, preconfigured with `flush_interval -1` for zero-buffering SSE streams), `/healthz` & `/readyz` probes, and persistent storage:
   ```bash
   BOTCAMP_DOMAIN="botcamp.example.com" \
     docker compose -f deploy/docker-compose.cloud.yml up -d --build
   ```
   *(See [`deploy/README.md`](./deploy/README.md) for SaaS `deploy/docker-compose.saas.yml` and air-gapped private `deploy/docker-compose.private.yml` topologies.)*

2. **Bidirectional Incremental Cloud Sync (`/v1/platform/sync/*`)**:
   A local desktop workspace can bind to a remote Cloud Server in **Settings → 云端同步与服务器**. Replication uses cursor-based delta pull (`GET /v1/platform/sync/pull`) and idempotent LWW delta push (`POST /v1/platform/sync/push`) to synchronize:
   - **Saved Messages & Notes** (`saved_notes`)
   - **Custom AI Assistants** (`custom_bots` prompts, ask/reject/memory rules)
   - **Deliverable Tasks & Variant Artifacts** (`tasks`)
   - **Joined & Founded Circles** (`circles`)
   - **Profile Preferences & Read Cursors** (`preferences`, `read_cursors`)

3. **Direct Cloud Mode & Installable Multi-Platform PWA**:
   - **Web & Mobile PWA**: Open your BotCamp Cloud Server URL on iOS, Android, iPadOS, Windows, or Linux and choose **Add to Home Screen / Install App** for a standalone full-screen experience with real-time SSE updates.
   - **Portable Cross-Platform Bundle (Linux / macOS / Windows WSL)**: Build or install the portable server/runner archive (`BotCamp-1.0.0-portable.tar.gz`) to run `botcamp start`, `botcamp server`, `botcamp worker`, or `botcamp runner` anywhere Node.js 24 is available:
     ```bash
     # Package portable archive locally
     bash scripts/build-portable-release.sh

     # Install portable CLI (--mode cli) or configure Cloud Server (--mode cloud)
     bash scripts/install-cloud-or-cli.sh --mode cli --tarball out/release/BotCamp-1.0.0-portable.tar.gz
     ```

---

## 3. Monorepo Workspace Layout

| Workspace | Path | Role |
| --- | --- | --- |
| `@botcamp/api` | `services/api` | HTTP/SSE API gateway, SQLite platform store, `/v1/platform/sync/*` cloud sync engine, and static Web UI host (default port `4020`) |
| `@botcamp/web` | `apps/web` | React + Vite Web & PWA client (Messages, Plaza & Circles, Pending review workbench, Cloud Sync modal, Living Loft 3D Studio, Settings) |
| `@botcamp/runner` | `apps/runner` | Local workstation execution daemon with SQLite ledger, managed isolated workspaces, secret filtering, and loopback control plane (default `127.0.0.1:4318`) |
| `@botcamp/worker` | `services/worker` | Background worker service (idempotent Outbox/Inbox dispatcher & staging TTL garbage collector) |
| `@botcamp/*` | `packages/*` | Shared contracts, policy engine, OAR host wrapper, agent adapters, provider clients, sync, content, and task core |
| `desktop/macos` | `desktop/macos` | Native macOS `BotCamp.app` Cocoa/WebKit shell, Retina icon & Grok-style DMG background generators, and deterministic `.DS_Store` builder |

---

## 4. Quick Start (Local Source Development)

### Prerequisites

- **Node.js** >= 24.0.0 (uses built-in `node:sqlite`)
- **pnpm** >= 9.0.0 (repo targets `pnpm@10.34.9`)

### Install, Build & Run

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

4. (Optional) Pair and start a local Runner daemon (loopback control plane on `http://127.0.0.1:4318`, pointed at either a local or remote `BOTCAMP_API_URL`):

```bash
# Pair with a short code or offer URI generated in Settings -> Runner
BOTCAMP_API_URL="https://botcamp.example.com" pnpm start:runner -- pair <short_code> --once

# Run the Runner daemon
BOTCAMP_API_URL="https://botcamp.example.com" pnpm start:runner
```

All three CLIs support `--help` / `-h` to print usage and environment options without starting background loops or binding ports.

---

## 5. Key Environment Variables

### API Service (`services/api`)

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP listen host |
| `PORT` | `4020` | HTTP listen port |
| `BOTCAMP_PLATFORM_DB_PATH` | `.botcamp-data/platform.sqlite` | SQLite database file path (`:memory:` supported for tests) |
| `BOTCAMP_DISABLE_DEMO_SEED` | `false` in dev, `true` in Docker | Fail-closed production mode (disables demo seed, auto-login, and dev impersonation) |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` | `saas` or `private` |
| `BOTCAMP_CORS_ORIGINS` | *(same-origin + loopback)* | Optional comma-separated allowlist of cross-origin Web/Desktop clients |
| `BOTCAMP_ALLOW_LOOPBACK_SYNC` | `false` (auto-enabled on loopback dev) | Permits `http://127.0.0.1` / `http://localhost` upstream URLs for local sync testing |

### Local Runner (`apps/runner`)

| Variable | Default | Description |
| --- | --- | --- |
| `BOTCAMP_API_URL` | `http://127.0.0.1:4020` | Upstream local or remote Cloud BotCamp API gateway URL |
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

---

## 6. Verification & Quality Gates

```bash
pnpm typecheck          # TypeScript check across all workspaces
pnpm lint               # ESLint across the repository
pnpm test               # Vitest test suite
pnpm verify:clean-room  # License, manifest, and permission-guard verification
pnpm check              # Full verification pipeline (clean-room + typecheck + lint + build + test)
```
