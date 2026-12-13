#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(node scripts/release-policy.ts build-version)"
export BOTCAMP_RELEASE_VERSION="$VERSION"

OUT_DIR="${BOTCAMP_PORTABLE_OUT_DIR:-$REPO_ROOT/out/release}"
if [[ "$OUT_DIR" != /* || "$OUT_DIR" == "/" ]]; then
  echo "BOTCAMP_PORTABLE_OUT_DIR must be an absolute build directory." >&2
  exit 1
fi
BUNDLE_BASENAME="BotCamp-${VERSION}-portable"
STAGE_ROOT="$OUT_DIR/portable-staging"
BUNDLE_DIR="$STAGE_ROOT/$BUNDLE_BASENAME"
TARBALL_FILENAME="${BUNDLE_BASENAME}.tar.gz"
TARBALL_PATH="$OUT_DIR/$TARBALL_FILENAME"

cleanup_portable_staging() {
  if [[ -n "${STAGE_ROOT:-}" && -d "${STAGE_ROOT:-}" ]]; then
    rm -rf "$STAGE_ROOT"
  fi
}
trap cleanup_portable_staging EXIT

if [[ "${BOTCAMP_SKIP_BUILD:-0}" != "1" ]]; then
  echo "==> [1/4] Building all BotCamp workspaces..."
  pnpm build
else
  echo "==> [1/4] Reusing existing workspace build outputs..."
fi

if ! grep -Fq "\"botcamp-app-shell-v$VERSION\"" apps/web/dist/client/sw.js; then
  echo "Rebuild the web client with BOTCAMP_RELEASE_VERSION=$VERSION before packaging." >&2
  exit 1
fi

echo "==> [2/4] Staging cross-platform portable bundle ($BUNDLE_BASENAME)..."
rm -rf "$STAGE_ROOT"
mkdir -p "$BUNDLE_DIR/bin" "$OUT_DIR"

export BOTCAMP_SOURCE_COMMIT="${BOTCAMP_SOURCE_COMMIT:-$(git rev-parse HEAD)}"
REPO_ROOT_ENV="$REPO_ROOT" BUNDLE_DIR_ENV="$BUNDLE_DIR" VERSION_ENV="$VERSION" node --input-type=module - <<'NODE_STAGE'
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const repoRoot = fs.realpathSync(path.resolve(process.env.REPO_ROOT_ENV));
const bundleDir = fs.realpathSync(path.resolve(process.env.BUNDLE_DIR_ENV));
const version = process.env.VERSION_ENV;

const WORKSPACE_PACKAGES = [
  "agent-adapter",
  "content",
  "contracts",
  "oar-host",
  "policy",
  "provider-clients",
  "runtime-extensions",
  "sync",
  "task-core",
];

function copySanitizedPackageJson(srcPkgPath, destPkgPath) {
  const raw = JSON.parse(fs.readFileSync(srcPkgPath, "utf8"));
  if (raw.exports && typeof raw.exports === "object" && raw.exports["."] && typeof raw.exports["."] === "object") {
    delete raw.exports["."]["@botcamp/source"];
  }
  fs.mkdirSync(path.dirname(destPkgPath), { recursive: true });
  fs.writeFileSync(destPkgPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

function copyDirectoryRequired(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required build directory: ${srcDir}`);
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true, verbatimSymlinks: true });
}

function collectReachablePnpmVirtualDirs(pnpmRoot, entrySymlinkPath) {
  const visited = new Set();
  function visitRealDir(realPkgDir) {
    const rel = path.relative(pnpmRoot, realPkgDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return;
    const virtualDir = rel.split(path.sep)[0];
    if (!virtualDir || visited.has(virtualDir)) return;
    visited.add(virtualDir);
    const nmDir = path.join(pnpmRoot, virtualDir, "node_modules");
    if (!fs.existsSync(nmDir)) return;
    for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
      const full = path.join(nmDir, entry.name);
      if (entry.name.startsWith("@") && entry.isDirectory()) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          const subFull = path.join(full, sub.name);
          if (sub.isSymbolicLink()) {
            visitRealDir(fs.realpathSync(subFull));
          }
        }
      } else if (entry.isSymbolicLink()) {
        visitRealDir(fs.realpathSync(full));
      }
    }
  }
  if (fs.existsSync(entrySymlinkPath)) {
    visitRealDir(fs.realpathSync(entrySymlinkPath));
  }
  return visited;
}

// Root legal/meta files & deploy baseline
for (const relFile of [
  "LICENSE",
  "NOTICE",
  "package.json",
  "README.md",
  "README.zh-CN.md",
  path.join("scripts", "install-cloud-or-cli.sh"),
  path.join("scripts", "botrank-snapshot.mjs"),
  path.join("scripts", "postgres-migrate.mjs"),
  path.join("scripts", "postgres-migrate-core.mjs"),
  path.join("deploy", "docker-compose.postgres.yml"),
  path.join("deploy", "postgres", "init-app.sh"),
  path.join("deploy", "postgres", "README.md"),
  path.join("docs", "botrank", "migration.md"),
  ...["README", "acceptance", "region-load", "migration", "objects", "query", "redis", "schema", "vector"].map(name => path.join("docs", "postgres", name + ".md")),
  path.join("deploy", "docker-compose.cloud.yml"),
  path.join("deploy", "docker-compose.saas.yml"),
  path.join("deploy", "docker-compose.private.yml"),
  path.join("deploy", "Caddyfile"),
  path.join("deploy", "README.md"),
  path.join("deploy", "docker-compose.region.yml"),
  path.join("deploy", "REGIONS.md"),
  path.join("deploy", "backup-region.sh"),
]) {
  const dest = path.join(bundleDir, relFile);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, relFile), dest);
}
fs.chmodSync(path.join(bundleDir, "deploy", "postgres", "init-app.sh"), 0o755);
// Internal builds need immutable documentation URLs even before any tag exists.
import { portableDocumentation } from "./scripts/release-policy.ts";
for (const section of ["botrank", "postgres"]) {
  const directory = path.join(bundleDir, "docs", section);
  for (const filename of fs.readdirSync(directory)) {
    const doc = path.join(directory, filename);
    const text = fs.readFileSync(doc, "utf8")
      .replaceAll("](../qa/", "](./docs/qa/")
      .replaceAll("](../../services/api/src/", `](https://github.com/LookJohnny/botcamp/blob/${process.env.BOTCAMP_SOURCE_COMMIT}/services/api/src/`);
    fs.writeFileSync(doc, portableDocumentation(text, process.env.BOTCAMP_SOURCE_COMMIT));
  }
}
for (const name of ["README.md", "README.zh-CN.md", "deploy/README.md", "deploy/REGIONS.md"]) {
  const readme = path.join(bundleDir, name);
  const source = fs.readFileSync(readme, "utf8");
  fs.writeFileSync(readme, portableDocumentation(source, process.env.BOTCAMP_SOURCE_COMMIT));
}
// The source Dockerfile requires the entire workspace. Portable images use
// the same compiled packages and dependency closure as bin/botcamp.
fs.copyFileSync(path.join(repoRoot, "deploy", "Dockerfile.portable"), path.join(bundleDir, "Dockerfile"));
fs.writeFileSync(path.join(bundleDir, ".dockerignore"),
  "*\n!package.json\n!apps/\n!services/\n!packages/\n!node_modules/\n");
fs.writeFileSync(path.join(bundleDir, "VERSION"), `${version}\n`, "utf8");

// Stage services (api + worker)
for (const svc of ["api", "worker"]) {
  copySanitizedPackageJson(
    path.join(repoRoot, "services", svc, "package.json"),
    path.join(bundleDir, "services", svc, "package.json"),
  );
  copyDirectoryRequired(
    path.join(repoRoot, "services", svc, "dist"),
    path.join(bundleDir, "services", svc, "dist"),
  );
}
const migrationsDir = path.join(repoRoot, "services", "api", "migrations");
if (fs.existsSync(migrationsDir)) {
  copyDirectoryRequired(migrationsDir, path.join(bundleDir, "services", "api", "migrations"));
}

// Stage apps (web + runner)
copySanitizedPackageJson(
  path.join(repoRoot, "apps", "web", "package.json"),
  path.join(bundleDir, "apps", "web", "package.json"),
);
const webDistClient = path.join(repoRoot, "apps", "web", "dist", "client");
copyDirectoryRequired(webDistClient, path.join(bundleDir, "apps", "web", "dist", "client"));
for (const requiredPwaFile of ["index.html", "sw.js", "manifest.webmanifest"]) {
  const stagedPwaPath = path.join(bundleDir, "apps", "web", "dist", "client", requiredPwaFile);
  if (!fs.existsSync(stagedPwaPath) || !fs.statSync(stagedPwaPath).isFile() || fs.statSync(stagedPwaPath).size === 0) {
    throw new Error(`Missing required built PWA asset in staged bundle: apps/web/dist/client/${requiredPwaFile}`);
  }
}
const webPublic = path.join(repoRoot, "apps", "web", "public");
if (fs.existsSync(webPublic)) {
  copyDirectoryRequired(webPublic, path.join(bundleDir, "apps", "web", "public"));
}

copySanitizedPackageJson(
  path.join(repoRoot, "apps", "runner", "package.json"),
  path.join(bundleDir, "apps", "runner", "package.json"),
);
copyDirectoryRequired(
  path.join(repoRoot, "apps", "runner", "dist"),
  path.join(bundleDir, "apps", "runner", "dist"),
);

// Stage workspace packages + relative node_modules/@botcamp/* links
const rootBotcampScope = path.join(bundleDir, "node_modules", "@botcamp");
fs.mkdirSync(rootBotcampScope, { recursive: true });
for (const pkg of WORKSPACE_PACKAGES) {
  copySanitizedPackageJson(
    path.join(repoRoot, "packages", pkg, "package.json"),
    path.join(bundleDir, "packages", pkg, "package.json"),
  );
  copyDirectoryRequired(
    path.join(repoRoot, "packages", pkg, "dist"),
    path.join(bundleDir, "packages", pkg, "dist"),
  );
  const linkPath = path.join(rootBotcampScope, pkg);
  const relTarget = path.relative(rootBotcampScope, path.join(bundleDir, "packages", pkg));
  fs.symlinkSync(relTarget, linkPath, "dir");
}

// Resolve each production dependency from its owner. Keep pnpm's peer-specific
// virtual paths and reconstruct relative links so the archive remains movable.
const pnpmSrcRoot = fs.realpathSync(path.join(repoRoot, "node_modules", ".pnpm"));
const owners = ["services/api", "services/worker", "apps/runner", ...WORKSPACE_PACKAGES.map(pkg => "packages/" + pkg)];
const virtualDirs = new Set();
const links = [];
for (const owner of owners) {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, owner, "package.json"), "utf8"));
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (spec.startsWith("workspace:")) continue;
    const entry = path.join(repoRoot, owner, "node_modules", name);
    const target = path.relative(pnpmSrcRoot, fs.realpathSync(entry));
    if (!target || target.startsWith("..") || path.isAbsolute(target)) {
      throw new Error(`Production dependency ${owner} → ${name} is outside the pnpm store`);
    }
    for (const dir of collectReachablePnpmVirtualDirs(pnpmSrcRoot, entry)) virtualDirs.add(dir);
    links.push({ owner, name, target });
  }
}
const pnpmDestRoot = path.join(bundleDir, "node_modules", ".pnpm");
fs.mkdirSync(pnpmDestRoot, { recursive: true });
for (const virtualDir of virtualDirs) {
  fs.cpSync(path.join(pnpmSrcRoot, virtualDir), path.join(pnpmDestRoot, virtualDir), {
    recursive: true,
    verbatimSymlinks: true,
  });
}
for (const { owner, name, target } of links) {
  const link = path.join(bundleDir, owner, "node_modules", name);
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.relative(path.dirname(link), path.join(pnpmDestRoot, target)), link, "dir");
}

// Verify every staged symlink inside the bundle resolves strictly within bundleDir
function assertAllSymlinksContainedInBundle(dirPath) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      let resolvedTarget;
      try {
        resolvedTarget = fs.realpathSync(full);
      } catch (err) {
        throw new Error(
          `Broken symlink in staged portable bundle: "${path.relative(bundleDir, full)}" (${err instanceof Error ? err.message : String(err)})`,
        );
      }
      if (resolvedTarget !== bundleDir && !resolvedTarget.startsWith(`${bundleDir}${path.sep}`)) {
        throw new Error(
          `Symlink in staged portable bundle escapes bundle root: "${path.relative(bundleDir, full)}" -> "${resolvedTarget}"`,
        );
      }
    } else if (entry.isDirectory()) {
      assertAllSymlinksContainedInBundle(full);
    }
  }
}
assertAllSymlinksContainedInBundle(bundleDir);
const apiRequire = createRequire(path.join(bundleDir, "services", "api", "package.json"));
for (const [name, symbol] of [["pg", "Pool"], ["@redis/client", "createClient"]]) {
  if (!fs.realpathSync(apiRequire.resolve(name)).startsWith(bundleDir + path.sep) ||
      typeof apiRequire(name)[symbol] !== "function") {
    throw new Error(`Missing bundled ${name} runtime`);
  }
}
for (const module of ["pg-worker", "pg-vector", "redis-bus", "object-admin"]) {
  if (!fs.statSync(path.join(bundleDir, "services", "api", "dist", "storage", module + ".js")).size) {
    throw new Error(`Missing bundled storage module ${module}`);
  }
}

console.log(
  JSON.stringify({
    event: "portable_bundle_staged",
    version,
    bundle_dir: bundleDir,
    workspace_packages: WORKSPACE_PACKAGES.length,
    pnpm_prod_virtual_dirs: virtualDirs.size,
  }),
);
NODE_STAGE

cat > "$BUNDLE_DIR/bin/botcamp" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail

resolve_script_dir() {
  local source="${BASH_SOURCE[0]}"
  while [[ -L "$source" ]]; do
    local dir
    dir="$(cd -P "$(dirname "$source")" && pwd)"
    source="$(readlink "$source")"
    [[ "$source" != /* ]] && source="$dir/$source"
  done
  cd -P "$(dirname "$source")/.." && pwd
}

BOTCAMP_HOME="$(resolve_script_dir)"
VERSION="1.0.0"
if [[ -f "$BOTCAMP_HOME/VERSION" ]]; then
  VERSION="$(tr -d '[:space:]' < "$BOTCAMP_HOME/VERSION")"
fi

require_node24() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js >= 24 is required to run BotCamp portable CLI." >&2
    exit 1
  fi
  local major
  major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  if [[ "$major" -lt 24 ]]; then
    echo "Error: BotCamp requires Node.js >= 24 (detected: $(node -v))." >&2
    exit 1
  fi
}

# Older launchers created relative databases under the bundle even if the
# caller's directory existed. Do not strand a populated database on upgrade.
prefer_existing_database() {
  local file="${BOTCAMP_PLATFORM_DB_PATH:-}"
  if [[ -n "$file" && "$file" != /* && ! -e "$file" && -f "$BOTCAMP_HOME/$file" ]]; then
    export BOTCAMP_PLATFORM_DB_PATH="$BOTCAMP_HOME/$file"
    echo "Using the existing database in the installation. Back it up before moving to an external data directory." >&2
  fi
}

print_usage() {
  cat <<EOF
BotCamp Portable CLI v${VERSION} (Linux / macOS / Windows WSL)

Usage:
  botcamp start  [--host 127.0.0.1] [--port 4020] [--data-dir ~/.botcamp-data]
                 Start full local workstation stack (API + Web UI + Worker + Runner)
  botcamp server [--host 0.0.0.0] [--port 4020] [--data-dir ~/.botcamp-data]
                 Start BotCamp Cloud / API Server (headless server mode)
  botcamp collab <action> [--api-url URL | --db-path FILE] [--json JSON]
                 Run collaboration commands (see botcamp collab --help)
  botcamp runner [pair <code|uri> [--once]]
                 Start local Runner daemon or pair against a remote Cloud Server
  botcamp worker [--help]
                 Start background lifecycle GC worker
  botcamp version
                 Show BotCamp version
  botcamp help
                 Show this help message

Key Environment Variables:
  HOST, PORT, BOTCAMP_PLATFORM_DB_PATH, BOTCAMP_DEPLOYMENT_MODE,
  BOTCAMP_CLEAN_WORKSPACE, BOTCAMP_DISABLE_DEMO_SEED,
  BOTCAMP_CORS_ORIGINS, BOTCAMP_API_URL
EOF
}

CMD="${1:-help}"
if [[ $# -gt 0 ]]; then
  shift
fi

case "$CMD" in
  -h|--help|help)
    print_usage
    exit 0
    ;;
  -v|--version|version)
    echo "BotCamp ${VERSION} portable"
    exit 0
    ;;
  server)
    require_node24
    HOST_VAL="${HOST:-0.0.0.0}"
    PORT_VAL="${PORT:-4020}"
    DATA_DIR=""
    PASS_ARGS=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host) HOST_VAL="${2:?--host requires a value}"; shift 2 ;;
        --port) PORT_VAL="${2:?--port requires a value}"; shift 2 ;;
        --data-dir) DATA_DIR="${2:?--data-dir requires a value}"; shift 2 ;;
        *) PASS_ARGS+=("$1"); shift ;;
      esac
    done
    export HOST="$HOST_VAL"
    export PORT="$PORT_VAL"
    export BOTCAMP_CLEAN_WORKSPACE="${BOTCAMP_CLEAN_WORKSPACE:-true}"
    export BOTCAMP_DISABLE_DEMO_SEED="${BOTCAMP_DISABLE_DEMO_SEED:-true}"
    if [[ -n "$DATA_DIR" ]]; then
      mkdir -p "$DATA_DIR"
      export BOTCAMP_PLATFORM_DB_PATH="$DATA_DIR/platform.sqlite"
    elif [[ -z "${BOTCAMP_PLATFORM_DB_PATH:-}" ]]; then
      mkdir -p "$HOME/.botcamp-data"
      export BOTCAMP_PLATFORM_DB_PATH="$HOME/.botcamp-data/platform.sqlite"
    fi
    prefer_existing_database
    # Keep user-provided data and backup paths relative to the caller.
    # Bash 3.2 treats an empty array as unset under nounset.
    exec node "$BOTCAMP_HOME/services/api/dist/cli.js" ${PASS_ARGS[@]+"${PASS_ARGS[@]}"}
    ;;
  collab)
    require_node24
    # v1.7.0 used this directory as cwd. Let the CLI find existing shelves
    # there without creating new user data under a replaceable release.
    export BOTCAMP_PORTABLE_HOME="$BOTCAMP_HOME"
    exec node "$BOTCAMP_HOME/services/api/dist/cli.js" collab ${@+"$@"}
    ;;
  worker)
    require_node24
    cd "$BOTCAMP_HOME"
    exec node "$BOTCAMP_HOME/services/worker/dist/cli.js" "$@"
    ;;
  runner)
    require_node24
    cd "$BOTCAMP_HOME"
    exec node "$BOTCAMP_HOME/apps/runner/dist/cli.js" "$@"
    ;;
  start)
    require_node24
    HOST_VAL="${HOST:-127.0.0.1}"
    PORT_VAL="${PORT:-4020}"
    DATA_DIR="${BOTCAMP_DATA_DIR:-$HOME/.botcamp-data}"
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host) HOST_VAL="${2:?--host requires a value}"; shift 2 ;;
        --port) PORT_VAL="${2:?--port requires a value}"; shift 2 ;;
        --data-dir) DATA_DIR="${2:?--data-dir requires a value}"; shift 2 ;;
        -h|--help) print_usage; exit 0 ;;
        *) echo "Unknown option for 'botcamp start': $1" >&2; exit 1 ;;
      esac
    done
    mkdir -p "$DATA_DIR"
    export HOST="$HOST_VAL"
    export PORT="$PORT_VAL"
    export BOTCAMP_PLATFORM_DB_PATH="${BOTCAMP_PLATFORM_DB_PATH:-$DATA_DIR/platform.sqlite}"
    prefer_existing_database
    export BOTCAMP_API_URL="${BOTCAMP_API_URL:-http://${HOST_VAL}:${PORT_VAL}}"
    export BOTCAMP_RUNNER_STATE_DIR="${BOTCAMP_RUNNER_STATE_DIR:-$DATA_DIR}"
    export BOTCAMP_LOCAL_WORKSTATION="${BOTCAMP_LOCAL_WORKSTATION:-1}"
    if [[ -z "${BOTCAMP_DEVICE_CREDENTIAL:-}" ]]; then
      WS_SECRET_FILE="$DATA_DIR/workstation-runner.secret"
      if [[ -f "$WS_SECRET_FILE" ]]; then
        BOTCAMP_DEVICE_CREDENTIAL="$(tr -d '[:space:]' < "$WS_SECRET_FILE")"
      fi
      if [[ -z "${BOTCAMP_DEVICE_CREDENTIAL:-}" || "${#BOTCAMP_DEVICE_CREDENTIAL}" -lt 24 ]]; then
        BOTCAMP_DEVICE_CREDENTIAL="bcc_ws_$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
        umask 077
        printf '%s\n' "$BOTCAMP_DEVICE_CREDENTIAL" > "$WS_SECRET_FILE"
      fi
      export BOTCAMP_DEVICE_CREDENTIAL
    fi
    export BOTCAMP_DEVICE_ID="${BOTCAMP_DEVICE_ID:-portable_workstation_runner}"

    PIDS=()
    cleanup_stack() {
      for pid in ${PIDS[@]+"${PIDS[@]}"}; do
        if kill -0 "$pid" 2>/dev/null; then
          kill "$pid" 2>/dev/null || true
        fi
      done
      wait 2>/dev/null || true
    }
    trap cleanup_stack INT TERM EXIT

    echo "==> Starting BotCamp local stack on http://${HOST_VAL}:${PORT_VAL} (data: ${DATA_DIR})"
    node "$BOTCAMP_HOME/services/api/dist/cli.js" &
    PIDS+=($!)
    node "$BOTCAMP_HOME/services/worker/dist/cli.js" &
    PIDS+=($!)
    if [[ "${BOTCAMP_DISABLE_RUNNER:-0}" != "1" ]]; then
      node "$BOTCAMP_HOME/apps/runner/dist/cli.js" &
      PIDS+=($!)
    fi

    wait "${PIDS[0]}"
    ;;
  *)
    echo "Unknown command: '$CMD'" >&2
    echo "" >&2
    print_usage >&2
    exit 1
    ;;
esac
LAUNCHER

chmod 755 "$BUNDLE_DIR/bin/botcamp"

echo "==> [3/4] Running standalone portable bundle smoke test..."
"$BUNDLE_DIR/bin/botcamp" version
"$BUNDLE_DIR/bin/botcamp" --help >/dev/null
node --input-type=module - "$BUNDLE_DIR/bin/botcamp" <<'NODE_SERVER_SMOKE'
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

// Let the OS allocate the port at bind time. All options are consumed by the
// launcher, exercising the empty argument list on macOS's native Bash.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "BotCamp server smoke "));
const server = spawn("/bin/bash", [
  process.argv[2], "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", dataDir,
], {
  env: { PATH: process.env.PATH, HOME: dataDir, TMPDIR: dataDir },
  stdio: ["ignore", "pipe", "inherit"],
  timeout: 30_000, killSignal: "SIGKILL",
});
const closed = once(server, "close");
try {
  let base;
  for await (const line of createInterface({ input: server.stdout })) {
    if (!line.includes("botcamp_api_started")) continue;
    const started = JSON.parse(line);
    if (started.event === "botcamp_api_started") {
      base = started.url;
      break;
    }
  }
  assert.match(base ?? "", /^http:\/\/127\.0\.0\.1:[1-9]\d*$/, "Portable server failed to start");
  assert.ok(fs.statSync(path.join(dataDir, "platform.sqlite")).isFile());
  async function request(route, status, init = {}) {
    const res = await fetch(base + route, { ...init, signal: AbortSignal.timeout(5_000) });
    assert.equal(res.status, status, route + " returned HTTP " + res.status);
    return res.json();
  }
  const ready = await request("/readyz", 200);
  assert.ok(ready.ready && ready.db_ok);
  const collaboration = "/v1/platform/collaboration";
  await request(collaboration, 401);
  const account = await request("/v1/platform/auth/register", 201, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: "smoke_user", display_name: "Smoke User", password: "smoke-password-123" }),
  });
  const headers = { authorization: "Bearer " + account.session_token };
  const home = await request(collaboration, 200, { headers });
  assert.ok(home.discovery && Array.isArray(home.projects));
  const collab = (...args) => spawnSync("/bin/bash", [process.argv[2], "collab", ...args], {
    env: { PATH: process.env.PATH, HOME: dataDir, TMPDIR: dataDir, BOTCAMP_SESSION_TOKEN: account.session_token },
    encoding: "utf8", timeout: 5_000,
  });
  const missing = collab();
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).ok, false);
  const cli = collab("home", "--api-url", base);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), { ok: true, data: home });
  const logout = await request("/v1/platform/auth/logout", 200, { method: "POST", headers });
  assert.equal(logout.revoked, true);
  await request(collaboration, 401, { headers });
} finally {
  server.kill("SIGTERM");
  try {
    assert.deepEqual(await closed, [0, null], "Portable server did not shut down cleanly");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
console.log("Native /bin/bash server smoke test OK: /readyz, collaboration auth and SIGTERM");
NODE_SERVER_SMOKE

BUNDLE_DIR_ENV="$BUNDLE_DIR" node --input-type=module - <<'NODE_SMOKE'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const bundleDir = process.env.BUNDLE_DIR_ENV;
if (!bundleDir) {
  throw new Error("Missing BUNDLE_DIR_ENV for portable bundle smoke test");
}
const apiEntryUrl = pathToFileURL(
  path.join(bundleDir, "services", "api", "dist", "index.js"),
).href;
const mod = await import(apiEntryUrl);
if (typeof mod.BotCampApiGateway !== "function" || typeof mod.CloudSyncService !== "function") {
  throw new Error("Portable bundle missing BotCampApiGateway or CloudSyncService export");
}
const smokeTmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-portable-smoke-"));
const dbPath = path.join(smokeTmp, "platform.sqlite");
const backupRoot = path.join(smokeTmp, "backups");
const prevBackupDir = process.env.BOTCAMP_BACKUP_DIR;
const prevAdminHandles = process.env.BOTCAMP_ADMIN_HANDLES;
process.env.BOTCAMP_BACKUP_DIR = backupRoot;
process.env.BOTCAMP_ADMIN_HANDLES = "smoke_admin";
const gw = new mod.BotCampApiGateway({
  autoSeedPlatform: false,
  platformDbPath: dbPath,
});
try {
  const health = await gw.dispatch({ method: "GET", path: "/healthz" });
  if (health.status !== 200 || !health.body.db_ok) {
    throw new Error("Portable bundle /healthz check failed");
  }
  const sw = await gw.dispatch({ method: "GET", path: "/sw.js" });
  if (sw.status !== 200 || typeof sw.body !== "string" || sw.body.trim().length === 0) {
    throw new Error(`Portable bundle /sw.js check failed (status=${String(sw.status)})`);
  }
  const manifest = await gw.dispatch({ method: "GET", path: "/manifest.webmanifest" });
  if (manifest.status !== 200 || typeof manifest.body !== "string" || manifest.body.trim().length === 0) {
    throw new Error(`Portable bundle /manifest.webmanifest check failed (status=${String(manifest.status)})`);
  }
  if (typeof gw.platformStore.backupBundleToDirAsync !== "function") {
    throw new Error("Portable bundle missing async backupBundleToDirAsync Worker method");
  }
  const reg = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/auth/register",
    headers: { "content-type": "application/json" },
    body: {
      handle: "smoke_admin",
      display_name: "Smoke Admin",
      password: "smoke-password-123",
    },
  });
  if (reg.status !== 200 && reg.status !== 201) {
    throw new Error(`Portable bundle register failed (status=${String(reg.status)})`);
  }
  let asyncCalls = 0;
  let syncCalls = 0;
  const origAsync = gw.platformStore.backupBundleToDirAsync.bind(gw.platformStore);
  const origSync = gw.platformStore.backupBundleToDir.bind(gw.platformStore);
  gw.platformStore.backupBundleToDirAsync = async (dir) => {
    asyncCalls += 1;
    return origAsync(dir);
  };
  gw.platformStore.backupBundleToDir = (dir) => {
    syncCalls += 1;
    return origSync(dir);
  };
  const backupRes = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/admin/backup",
    headers: {
      authorization: `Bearer ${reg.body.session_token}`,
      "content-type": "application/json",
    },
    isLoopbackRequest: true,
    body: {},
  });
  if (backupRes.status !== 201 || asyncCalls !== 1 || syncCalls !== 0) {
    throw new Error(
      `Portable bundle /v1/platform/admin/backup failed (status=${String(backupRes.status)}, asyncCalls=${String(asyncCalls)}, syncCalls=${String(syncCalls)})`,
    );
  }
  const verified = mod.PlatformStore.verifyBackupBundleDir(backupRes.body.backup_dir);
  if (!verified.ok) {
    throw new Error("Portable bundle backup verification failed");
  }
  console.log(
    "Portable bundle smoke test OK:",
    JSON.stringify({
      status: health.status,
      db_ok: health.body.db_ok,
      sw_status: sw.status,
      manifest_status: manifest.status,
      backup_status: backupRes.status,
      backup_worker_calls: asyncCalls,
    }),
  );
} finally {
  gw.close();
  if (prevBackupDir === undefined) {
    delete process.env.BOTCAMP_BACKUP_DIR;
  } else {
    process.env.BOTCAMP_BACKUP_DIR = prevBackupDir;
  }
  if (prevAdminHandles === undefined) {
    delete process.env.BOTCAMP_ADMIN_HANDLES;
  } else {
    process.env.BOTCAMP_ADMIN_HANDLES = prevAdminHandles;
  }
  fs.rmSync(smokeTmp, { recursive: true, force: true });
}
NODE_SMOKE
BUNDLE_DIR_ENV="$BUNDLE_DIR" node --input-type=commonjs -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
(async () => {
  const apiEntryUrl = pathToFileURL(
    path.join(process.env.BUNDLE_DIR_ENV, "services", "api", "dist", "index.js"),
  ).href;
  const mod = await import(apiEntryUrl);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-portable-cjs-smoke-"));
  const gw = new mod.BotCampApiGateway({
    autoSeedPlatform: false,
    platformDbPath: path.join(tmp, "platform.sqlite"),
  });
  try {
    const outDir = path.join(tmp, "backup-cjs");
    const manifest = await gw.platformStore.backupBundleToDirAsync(outDir);
    if (!manifest || !manifest.complete) {
      throw new Error("CJS-host backup Worker returned incomplete manifest");
    }
    const verified = mod.PlatformStore.verifyBackupBundleDir(outDir);
    if (!verified.ok) {
      throw new Error("CJS-host backup bundle verification failed");
    }
  } finally {
    gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
'

echo "==> [4/4] Archiving $TARBALL_FILENAME and updating SHA256SUMS.txt..."
TAR_METADATA_ARGS=()
TAR_LIST_ARGS=()
if tar --no-mac-metadata -cf /dev/null -T /dev/null 2>/dev/null; then
  TAR_METADATA_ARGS+=(--no-mac-metadata)
  # macOS bsdtar silently folds AppleDouble records into their siblings even
  # in list mode. Disable that reader feature to count the raw entries.
  TAR_LIST_ARGS+=('--options=tar:!mac-ext')
fi
candidate="$STAGE_ROOT/$TARBALL_FILENAME"
COPYFILE_DISABLE=1 tar ${TAR_METADATA_ARGS[@]+"${TAR_METADATA_ARGS[@]}"} --exclude='._*' \
  -czf "$candidate" -C "$STAGE_ROOT" "$BUNDLE_BASENAME"
# Consume the whole listing so pipefail also catches a corrupt archive.
appledouble_count="$(tar ${TAR_LIST_ARGS[@]+"${TAR_LIST_ARGS[@]}"} -tzf "$candidate" |
  LC_ALL=C awk '/(^|\/)\._/ { n++ } END { print n+0 }')"
if [[ "$appledouble_count" != 0 ]]; then
  echo "Portable archive contains $appledouble_count AppleDouble entries" >&2
  exit 1
fi
mv -f "$candidate" "$TARBALL_PATH"
rm -rf "$STAGE_ROOT"

compute_sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    node -e "
      const crypto = require('node:crypto');
      const fs = require('node:fs');
      const h = crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex');
      console.log(h + '  ' + process.argv[1]);
    " "$1"
  fi
}

(
  cd "$OUT_DIR"
  NEW_LINE="$(compute_sha256 "$TARBALL_FILENAME")"
  if [[ -f "SHA256SUMS.txt" ]]; then
    grep -v "  ${TARBALL_FILENAME}\$" "SHA256SUMS.txt" > "SHA256SUMS.txt.tmp" || true
    mv "SHA256SUMS.txt.tmp" "SHA256SUMS.txt"
  fi
  echo "$NEW_LINE" >> "SHA256SUMS.txt"
)

echo "==> Done!"
ls -lh "$TARBALL_PATH" "$OUT_DIR/SHA256SUMS.txt"
grep "$TARBALL_FILENAME" "$OUT_DIR/SHA256SUMS.txt"
