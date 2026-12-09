#!/usr/bin/env bash
set -euo pipefail

VERSION="${BOTCAMP_RELEASE_VERSION:-1.1.0}"
MODE="cli"
TARBALL_PATH=""
CHECKSUM_FILE=""
INSTALL_DIR="${BOTCAMP_INSTALL_DIR:-$HOME/.local/share/botcamp}"
BIN_DIR="${BOTCAMP_BIN_DIR:-$HOME/.local/bin}"
CLOUD_DIR="${BOTCAMP_CLOUD_DIR:-$HOME/botcamp-cloud}"
CLOUD_DOMAIN="${BOTCAMP_DOMAIN:-:80}"
CADDY_EMAIL_VAL="${CADDY_EMAIL:-}"
RELEASE_REPO="${BOTCAMP_RELEASE_REPO:-LookJohnny/botcamp}"
TARBALL_URL="${BOTCAMP_TARBALL_URL:-}"
DRY_RUN="0"

print_usage() {
  cat <<EOF
BotCamp Universal Installer (Linux / macOS / Windows WSL)

Usage:
  install-cloud-or-cli.sh [--mode cli|cloud] [options]

Modes:
  --mode cli      Install portable BotCamp CLI & local workstation runtime (default)
  --mode cloud    Configure 1-command Docker Compose Public Cloud Server (Caddy HTTPS + SQLite WAL)

CLI Mode Options:
  --version <ver>       Release version (default: ${VERSION})
  --tarball <path>      Install from a local BotCamp-<ver>-portable.tar.gz archive
  --checksums <path>    Optional SHA256SUMS.txt file for archive integrity verification
  --install-dir <dir>   Target runtime directory (default: ${INSTALL_DIR})
  --bin-dir <dir>       Target bin symlink directory (default: ${BIN_DIR})

Cloud Mode Options:
  --domain <host>       Public domain for Caddy automatic HTTPS (default: :80)
  --email <email>       Optional ACME email for Let's Encrypt
  --dir <dir>           Cloud deployment directory (default: ${CLOUD_DIR})
  --dry-run             Stage files without invoking docker compose up

General Options:
  -h, --help            Show this help message

Examples:
  # Install portable CLI from local build output
  bash scripts/install-cloud-or-cli.sh --mode cli --tarball out/release/BotCamp-1.1.0-portable.tar.gz

  # Deploy 1-command public Cloud Server on a VPS
  bash scripts/install-cloud-or-cli.sh --mode cloud --domain cloud.yourdomain.com --email ops@yourdomain.com
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="${2:?--mode requires cli or cloud}"; shift 2 ;;
    --version) VERSION="${2:?--version requires a value}"; shift 2 ;;
    --tarball) TARBALL_PATH="${2:?--tarball requires a path}"; shift 2 ;;
    --checksums) CHECKSUM_FILE="${2:?--checksums requires a path}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:?--install-dir requires a path}"; shift 2 ;;
    --bin-dir) BIN_DIR="${2:?--bin-dir requires a path}"; shift 2 ;;
    --domain) CLOUD_DOMAIN="${2:?--domain requires a value}"; shift 2 ;;
    --email) CADDY_EMAIL_VAL="${2:?--email requires a value}"; shift 2 ;;
    --dir) CLOUD_DIR="${2:?--dir requires a path}"; shift 2 ;;
    --dry-run) DRY_RUN="1"; shift ;;
    -h|--help) print_usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; print_usage >&2; exit 1 ;;
  esac
done

compute_sha256_hex() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    node -e "
      const crypto = require('node:crypto');
      const fs = require('node:fs');
      console.log(crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));
    " "$1"
  fi
}

TMP_DOWNLOAD_DIR=""
cleanup_tmp() {
  if [[ -n "${TMP_DOWNLOAD_DIR:-}" && -d "${TMP_DOWNLOAD_DIR:-}" ]]; then
    rm -rf "$TMP_DOWNLOAD_DIR"
  fi
}
trap cleanup_tmp EXIT

install_cli() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Warning: Node.js >= 24 is not currently on PATH. Install Node.js 24+ before running 'botcamp'." >&2
  else
    local major
    major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
    if [[ "$major" -lt 24 ]]; then
      echo "Warning: Detected Node $(node -v); BotCamp requires Node.js >= 24." >&2
    fi
  fi

  local archive_file="$TARBALL_PATH"
  if [[ -z "$archive_file" ]]; then
    local url="${TARBALL_URL:-https://github.com/${RELEASE_REPO}/releases/download/v${VERSION}/BotCamp-${VERSION}-portable.tar.gz}"
    TMP_DOWNLOAD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-install.XXXXXX")"
    archive_file="$TMP_DOWNLOAD_DIR/BotCamp-${VERSION}-portable.tar.gz"
    echo "==> Downloading BotCamp ${VERSION} portable bundle from ${url}..."
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL "$url" -o "$archive_file"
    elif command -v wget >/dev/null 2>&1; then
      wget -qO "$archive_file" "$url"
    else
      echo "Error: Neither curl nor wget is available to download ${url}." >&2
      exit 1
    fi
  fi

  if [[ ! -f "$archive_file" ]]; then
    echo "Error: Tarball not found at '$archive_file'." >&2
    exit 1
  fi

  if [[ -n "$CHECKSUM_FILE" ]]; then
    if [[ ! -f "$CHECKSUM_FILE" ]]; then
      echo "Error: Checksum file not found at '$CHECKSUM_FILE'." >&2
      exit 1
    fi
    local basename_file expected actual
    basename_file="$(basename "$archive_file")"
    expected="$(awk -v f="$basename_file" '$2 == f {print $1}' "$CHECKSUM_FILE" | head -n 1)"
    if [[ -z "$expected" ]]; then
      echo "Error: No checksum entry found for '$basename_file' in '$CHECKSUM_FILE'." >&2
      exit 1
    fi
    actual="$(compute_sha256_hex "$archive_file")"
    if [[ "$actual" != "$expected" ]]; then
      echo "Error: SHA-256 mismatch for '$basename_file' (expected $expected, got $actual)." >&2
      exit 1
    fi
    echo "==> Verified SHA-256 checksum ($actual)"
  fi

  echo "==> Installing BotCamp portable runtime into ${INSTALL_DIR}..."
  rm -rf "$INSTALL_DIR"
  mkdir -p "$INSTALL_DIR" "$BIN_DIR"
  tar -xzf "$archive_file" --strip-components=1 -C "$INSTALL_DIR"
  chmod 755 "$INSTALL_DIR/bin/botcamp"
  ln -sf "$INSTALL_DIR/bin/botcamp" "$BIN_DIR/botcamp"

  echo "==> BotCamp CLI installed successfully!"
  echo "    Binary : $BIN_DIR/botcamp"
  echo "    Runtime: $INSTALL_DIR"
  if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
    echo ""
    echo "Add '${BIN_DIR}' to your PATH:"
    echo "    export PATH=\"${BIN_DIR}:\$PATH\""
  fi
  echo ""
  echo "Next steps:"
  echo "    botcamp start          # Launch local BotCamp workstation + Web UI on :4020"
  echo "    botcamp server         # Launch headless Cloud / API server"
  echo "    botcamp runner pair    # Pair local assistant runner with a Cloud Server"
}

install_cloud() {
  local script_dir repo_root
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  repo_root="$(cd "$script_dir/.." && pwd)"

  if [[ "$DRY_RUN" != "1" ]]; then
    if ! command -v docker >/dev/null 2>&1; then
      echo "Error: Docker is required for --mode cloud. Install Docker Engine + Compose v2 first." >&2
      exit 1
    fi
    if ! docker compose version >/dev/null 2>&1; then
      echo "Error: Docker Compose v2 ('docker compose') is required." >&2
      exit 1
    fi
  fi

  mkdir -p "$CLOUD_DIR"
  cat > "$CLOUD_DIR/.env" <<EOF
BOTCAMP_DOMAIN=${CLOUD_DOMAIN}
CADDY_EMAIL=${CADDY_EMAIL_VAL}
BOTCAMP_HTTP_PORT=${BOTCAMP_HTTP_PORT:-80}
BOTCAMP_HTTPS_PORT=${BOTCAMP_HTTPS_PORT:-443}
BOTCAMP_CORS_ORIGINS=${BOTCAMP_CORS_ORIGINS:-}
EOF

  if [[ -f "$repo_root/deploy/docker-compose.cloud.yml" && -f "$repo_root/deploy/Caddyfile" ]]; then
    echo "==> Staging Cloud Server configuration in ${CLOUD_DIR}..."
    cp "$repo_root/deploy/Caddyfile" "$CLOUD_DIR/Caddyfile"
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "==> Dry run complete. To launch from repository root:"
      echo "    docker compose --env-file \"$CLOUD_DIR/.env\" -f \"$repo_root/deploy/docker-compose.cloud.yml\" up -d --build"
      return 0
    fi
    echo "==> Launching BotCamp Cloud Server (api + worker + caddy)..."
    docker compose --env-file "$CLOUD_DIR/.env" -f "$repo_root/deploy/docker-compose.cloud.yml" up -d --build
    echo "==> BotCamp Cloud Server is starting! Check health:"
    echo "    docker compose -f \"$repo_root/deploy/docker-compose.cloud.yml\" ps"
  else
    echo "Error: Could not find deploy/docker-compose.cloud.yml relative to this installer." >&2
    echo "Clone the BotCamp repository first, then run:" >&2
    echo "  BOTCAMP_DOMAIN=${CLOUD_DOMAIN} docker compose -f deploy/docker-compose.cloud.yml up -d --build" >&2
    exit 1
  fi
}

case "$MODE" in
  cli)
    install_cli
    ;;
  cloud)
    install_cloud
    ;;
  *)
    echo "Error: Invalid --mode '$MODE'. Expected 'cli' or 'cloud'." >&2
    exit 1
    ;;
esac
