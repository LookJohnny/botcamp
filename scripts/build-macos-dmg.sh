#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(node scripts/release-policy.ts build-version)"
export BOTCAMP_RELEASE_VERSION="$VERSION"

ARCH="$(uname -m)"
PREVIEW="${BOTCAMP_MACOS_PREVIEW:-0}"
OUT_DIR="${BOTCAMP_MACOS_OUT_DIR:-$REPO_ROOT/out/release}"
DMG_SUFFIX=""
if [[ "$PREVIEW" == "1" ]]; then
  OUT_DIR="${BOTCAMP_MACOS_OUT_DIR:-$REPO_ROOT/out/preview}"
  DMG_SUFFIX="-preview"
fi
if [[ "$OUT_DIR" != /* || "$OUT_DIR" == "/" ]]; then
  echo "BOTCAMP_MACOS_OUT_DIR must be an absolute build directory." >&2
  exit 1
fi
source scripts/macos-signing.sh
configure_macos_signing
MIN_MACOS="$(plutil -extract LSMinimumSystemVersion raw desktop/macos/Info.plist)"
SHORT_VERSION="${VERSION%%-*}"
BUILD_NUMBER="$(node scripts/release-policy.ts mac-build-number)"
APP_NAME="BotCamp.app"
APP_BUNDLE="$OUT_DIR/$APP_NAME"
DMG_ASSETS_DIR="$OUT_DIR/.dmg-assets"
DMG_BG_TIFF="$DMG_ASSETS_DIR/background.tiff"
DMG_MOCKUP_PNG="$OUT_DIR/dmg-installer-mockup.png"
DMG_STAGING="$OUT_DIR/dmg-staging"
DMG_RW_PATH="$OUT_DIR/BotCamp-${VERSION}-macos-${ARCH}-rw.dmg"
DMG_FILENAME="BotCamp-${VERSION}-macos-${ARCH}${DMG_SUFFIX}.dmg"
DMG_PATH="$OUT_DIR/$DMG_FILENAME"
DMG_CANDIDATE="$DMG_ASSETS_DIR/$DMG_FILENAME"
SWIFT_MODULE_CACHE="${TMPDIR:-/tmp}/botcamp-swift-module-cache"

MOUNT_DEV=""
SELF_TEST_DIR=""
RO_APP_DIR=""

cleanup_self_test() {
  if [[ -n "$RO_APP_DIR" && -d "$RO_APP_DIR" ]]; then
    chmod -R u+w "$RO_APP_DIR" 2>/dev/null || true
    rm -rf "$RO_APP_DIR"
    RO_APP_DIR=""
  fi
  if [[ -n "$SELF_TEST_DIR" && -d "$SELF_TEST_DIR" ]]; then
    rm -rf "$SELF_TEST_DIR"
    SELF_TEST_DIR=""
  fi
}

cleanup_all() {
  if [[ -n "$MOUNT_DEV" ]]; then
    hdiutil detach "$MOUNT_DEV" -quiet 2>/dev/null || hdiutil detach "$MOUNT_DEV" -force 2>/dev/null || true
    MOUNT_DEV=""
  fi
  cleanup_self_test
  rm -rf "$DMG_RW_PATH" "$DMG_STAGING" "$DMG_ASSETS_DIR" 2>/dev/null || true
}
trap cleanup_all EXIT

render_dmg_visual_assets() {
  mkdir -p "$DMG_ASSETS_DIR" "$SWIFT_MODULE_CACHE" "$OUT_DIR"
  local bg_tool="$DMG_ASSETS_DIR/generate_dmg_background"
  swiftc -O \
    -swift-version 5 \
    -module-cache-path "$SWIFT_MODULE_CACHE" \
    -framework AppKit \
    "$REPO_ROOT/desktop/macos/generate_dmg_background.swift" \
    -o "$bg_tool"
  "$bg_tool" "$DMG_BG_TIFF" \
    --mockup "$DMG_MOCKUP_PNG" \
    --app-icon "$APP_BUNDLE/Contents/Resources/AppIcon.icns" \
    --version "$VERSION"
  rm -f "$bg_tool"
}

if [[ "${BOTCAMP_FINALIZE_ONLY:-0}" != "1" ]]; then
  if [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt "$(cat .node-version)" ]]; then
    echo "The bundled runtime needs Node $(cat .node-version) or later (found $(node -v))." >&2
    exit 1
  fi
  if [[ "${BOTCAMP_SKIP_BUILD:-0}" != "1" ]]; then
    echo "==> [1/7] Building all BotCamp workspaces..."
    pnpm build
  else
    echo "==> [1/7] Reusing existing workspace build outputs..."
  fi

  if ! grep -Fq "\"botcamp-app-shell-v$VERSION\"" apps/web/dist/client/sw.js; then
    echo "Rebuild the web client with BOTCAMP_RELEASE_VERSION=$VERSION before packaging." >&2
    exit 1
  fi

  echo "==> [2/7] Preparing clean $APP_NAME bundle structure..."
  rm -rf "$APP_BUNDLE" "$DMG_STAGING" "$DMG_RW_PATH"
  mkdir -p \
    "$APP_BUNDLE/Contents/MacOS" \
    "$APP_BUNDLE/Contents/Resources" \
    "$SWIFT_MODULE_CACHE"

  sed "s|__BOTCAMP_VERSION__|$SHORT_VERSION|g; s|__BOTCAMP_BUILD__|$BUILD_NUMBER|g; s|__BOTCAMP_RELEASE__|$VERSION|g" \
    "$REPO_ROOT/desktop/macos/Info.plist" \
    > "$APP_BUNDLE/Contents/Info.plist"

  echo "==> [3/7] Generating Retina AppIcon.icns and Grok-style HiDPI DMG background..."
  ICON_WORK="$OUT_DIR/icon-build"
  rm -rf "$ICON_WORK"
  mkdir -p "$ICON_WORK"
  swiftc -O \
    -swift-version 5 \
    -module-cache-path "$SWIFT_MODULE_CACHE" \
    -framework AppKit \
    "$REPO_ROOT/desktop/macos/generate_icon.swift" \
    -o "$ICON_WORK/generate_icon"
  "$ICON_WORK/generate_icon" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
  rm -rf "$ICON_WORK"

  render_dmg_visual_assets

  echo "==> [4/7] Compiling native macOS BotCamp launcher (Hybrid Cloud/Local Cocoa + WebKit)..."
  swiftc -O \
    -target "${ARCH}-apple-macosx${MIN_MACOS}" \
    -swift-version 5 \
    -module-cache-path "$SWIFT_MODULE_CACHE" \
    -framework Cocoa \
    -framework WebKit \
    -framework Security \
    "$REPO_ROOT/desktop/macos/BotCampMain.swift" \
    -o "$APP_BUNDLE/Contents/MacOS/BotCamp"
  chmod 755 "$APP_BUNDLE/Contents/MacOS/BotCamp"

  echo "==> [5/7] Staging embedded Node 24 runtime and production services..."
  NODE_BIN_PATH="$(command -v node)"
  node "$REPO_ROOT/scripts/stage-desktop-runtime.ts" "$APP_BUNDLE/Contents/Resources" "$NODE_BIN_PATH"

  echo "==> Inside-out $SIGNING_MODE code signing $APP_NAME for Apple Silicon execution..."
  while IFS= read -r -d '' nested_macho; do
    sign_macos_code "$nested_macho"
  done < <(find "$APP_BUNDLE/Contents/Resources/app" -type f \( -name "*.node" -o -name "*.dylib" \) -print0)
  sign_macos_code "$APP_BUNDLE/Contents/Resources/runtime/bin/node"
  sign_macos_code "$APP_BUNDLE/Contents/MacOS/BotCamp"
  sign_macos_code "$APP_BUNDLE"
fi
plist="$APP_BUNDLE/Contents/Info.plist"
if [[ "$(plutil -extract BotCampReleaseVersion raw "$plist")" != "$VERSION" ||
      "$(plutil -extract CFBundleShortVersionString raw "$plist")" != "$SHORT_VERSION" ||
      "$(plutil -extract CFBundleVersion raw "$plist")" != "$BUILD_NUMBER" ]]; then
  echo "The staged macOS bundle does not match version $VERSION." >&2
  exit 1
fi
codesign --verify --deep --strict "$APP_BUNDLE"

if [[ "${BOTCAMP_STAGE_ONLY:-0}" == "1" ]]; then
  echo "==> Staged and signed $APP_BUNDLE (skipping self-test & DMG finalize)."
  exit 0
fi

if [[ ! -f "$DMG_BG_TIFF" ]]; then
  render_dmg_visual_assets
fi

echo "==> [6/7] Verifying Finder layout, bundled services, web assets and A2A discovery..."
python3 -B "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --self-test

SELF_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-app-selftest.XXXXXX")"
RO_APP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-ro-bundle.XXXXXX")"
# macOS cp -c uses independent copy-on-write clones on APFS and copies elsewhere.
cp -cR "$APP_BUNDLE" "$RO_APP_DIR/$APP_NAME"
chmod -R a-w "$RO_APP_DIR/$APP_NAME"
RO_RESOURCES="$RO_APP_DIR/$APP_NAME/Contents/Resources"
(
  cd "$RO_RESOURCES/app"
  "$RO_RESOURCES/runtime/bin/node" "$REPO_ROOT/scripts/verify-desktop-runtime.ts" "$SELF_TEST_DIR"
)
if [[ "$PREVIEW" == "1" ]]; then
  echo "==> Preview only: no live loopback launch or Finder mount. Do not publish this image as a release."
else
  if ! env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$SELF_TEST_DIR" \
    CFFIXED_USER_HOME="$SELF_TEST_DIR" TMPDIR="$SELF_TEST_DIR/" \
    BOTCAMP_REMOTE_SERVER_URL="" BOTCAMP_DESKTOP_DATA_DIR="$SELF_TEST_DIR" \
    "$RO_APP_DIR/$APP_NAME/Contents/MacOS/BotCamp" --self-test; then
    # The temporary log is deleted on exit. Report a bind error without dumping app logs.
    grep -E '^Error: listen [A-Z_]+:' "$SELF_TEST_DIR/logs/api.log" >&2 2>/dev/null || true
    exit 1
  fi
fi
cleanup_self_test
if [[ "$SIGNING_MODE" == developer-id ]]; then
  notarize_and_staple "$APP_BUNDLE" app
fi

echo "==> [7/7] Packaging Grok-style Drag-to-Applications Disk Image ($DMG_FILENAME)..."
rm -rf "$DMG_STAGING" "$DMG_RW_PATH"
mkdir -p "$DMG_STAGING/.background"

# Only BotCamp.app and Applications appear in the window (Gatekeeper footnote is baked into background.tiff)
cp -cR "$APP_BUNDLE" "$DMG_STAGING/$APP_NAME"
ln -s /Applications "$DMG_STAGING/Applications"
cp "$DMG_BG_TIFF" "$DMG_STAGING/.background/background.tiff"
cp "$APP_BUNDLE/Contents/Resources/AppIcon.icns" "$DMG_STAGING/.VolumeIcon.icns"

hide_dmg_metadata() {
  local root="$1"
  chflags hidden "$root/.background" "$root/.VolumeIcon.icns" 2>/dev/null || true
  if command -v SetFile >/dev/null 2>&1; then
    SetFile -a V "$root/.background" 2>/dev/null || true
    SetFile -a V "$root/.VolumeIcon.icns" 2>/dev/null || true
    SetFile -a C "$root" 2>/dev/null || true
  fi
}

hide_dmg_metadata "$DMG_STAGING"

# Pre-seed deterministic .DS_Store in staging before creating writable UDRW volume
python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" \
  "$DMG_STAGING/.DS_Store" \
  --volume-name "BotCamp" \
  --app-name "$APP_NAME" \
  --volume-root "$DMG_STAGING" \
  --background-file "$DMG_STAGING/.background/background.tiff"
python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --verify "$DMG_STAGING/.DS_Store" --app-name "$APP_NAME"

# Only detach the device attached by this build. Other BotCamp volumes may be in use.
build_mounted_image() {
rw_attempt=1
until hdiutil create \
  -volname "BotCamp" \
  -srcfolder "$DMG_STAGING" \
  -fs HFS+ \
  -fsargs "-c c=64,a=16,e=16" \
  -format UDRW \
  -ov \
  "$DMG_RW_PATH"; do
  if (( rw_attempt >= 5 )); then
    echo "hdiutil create (UDRW) failed after 5 attempts" >&2
    exit 1
  fi
  echo "hdiutil create transient busy error (attempt $rw_attempt/5), retrying in 2s..."
  rw_attempt=$((rw_attempt + 1))
  sleep 2
done

ATTACH_OUTPUT="$(hdiutil attach -readwrite -noverify -noautoopen -nobrowse "$DMG_RW_PATH")"
MOUNT_DEV="$(printf '%s\n' "$ATTACH_OUTPUT" | awk '/^\/dev\/disk/ { print $1; exit }')"
MOUNT_DIR="$(printf '%s\n' "$ATTACH_OUTPUT" | sed -n 's/.*\(\/Volumes\/.*\)$/\1/p' | head -n 1)"

if [[ -z "$MOUNT_DEV" || -z "$MOUNT_DIR" || ! -d "$MOUNT_DIR" ]]; then
  echo "Failed to determine mounted volume path from hdiutil attach output:" >&2
  echo "$ATTACH_OUTPUT" >&2
  exit 1
fi

echo "==> Customizing mounted volume at $MOUNT_DIR ($MOUNT_DEV)..."
# Write the complete layout below while the volume is hidden from Finder.
# Opening another disk by name can target an already-mounted copy of BotCamp.
# Generate macOS binary bookmark (pBBk) for the real mounted /.background/background.tiff
BOOKMARK_TMP="$DMG_ASSETS_DIR/background.bookmark"
rm -f "$BOOKMARK_TMP"
swift -module-cache-path "$SWIFT_MODULE_CACHE" - "$MOUNT_DIR/.background/background.tiff" "$BOOKMARK_TMP" <<'SWIFTEOF' 2>/dev/null || true
import Foundation
let args = CommandLine.arguments
if args.count >= 3 {
  let targetURL = URL(fileURLWithPath: args[1])
  let outURL = URL(fileURLWithPath: args[2])
  if let bm = try? targetURL.bookmarkData(options: [.minimalBookmark], includingResourceValuesForKeys: nil, relativeTo: nil) {
    try? bm.write(to: outURL, options: .atomic)
  }
}
SWIFTEOF

# Write & verify deterministic spec-compliant .DS_Store with real HFS+ CNIDs (and pBBk when available)
DSSTORE_ARGS=(
  "$MOUNT_DIR/.DS_Store"
  --volume-name "BotCamp"
  --app-name "$APP_NAME"
  --volume-root "$MOUNT_DIR"
  --background-file "$MOUNT_DIR/.background/background.tiff"
)
if [[ -s "$BOOKMARK_TMP" ]]; then
  DSSTORE_ARGS+=(--bookmark-file "$BOOKMARK_TMP")
fi

python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" ${DSSTORE_ARGS[@]+"${DSSTORE_ARGS[@]}"}
python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --verify "$MOUNT_DIR/.DS_Store" --app-name "$APP_NAME"

# Restore the volume icon last, after layout changes, and check both images.
cp "$APP_BUNDLE/Contents/Resources/AppIcon.icns" "$MOUNT_DIR/.VolumeIcon.icns"
hide_dmg_metadata "$MOUNT_DIR"
cmp "$MOUNT_DIR/.VolumeIcon.icns" "$MOUNT_DIR/$APP_NAME/Contents/Resources/AppIcon.icns"
rm -rf "$MOUNT_DIR/.fseventsd" "$MOUNT_DIR/.Trashes" 2>/dev/null || true
sync

detach_attempt=1
until hdiutil detach "$MOUNT_DEV" -quiet 2>/dev/null || hdiutil detach "$MOUNT_DEV" -force; do
  if (( detach_attempt >= 5 )); then
    echo "Failed to detach $MOUNT_DEV after 5 attempts" >&2
    exit 1
  fi
  detach_attempt=$((detach_attempt + 1))
  sleep 1
done
MOUNT_DEV=""
}

if [[ "$PREVIEW" == "1" ]]; then
  # Author a file-backed HFS+ image without mounting a disk or driving Finder.
  hdiutil makehybrid -hfs -hfs-volume-name BotCamp -o "$DMG_RW_PATH" "$DMG_STAGING"
else
  build_mounted_image
fi
rm -rf "$DMG_STAGING"

# Limit concurrent compression buffers while both images are on disk.
conv_attempt=1
until hdiutil convert \
  "$DMG_RW_PATH" \
  -format UDZO \
  -tasks 2 \
  -imagekey zlib-level=9 \
  -ov \
  -o "$DMG_CANDIDATE"; do
  if (( conv_attempt >= 5 )); then
    echo "hdiutil convert (UDZO) failed after 5 attempts" >&2
    exit 1
  fi
  echo "hdiutil convert failed (attempt $conv_attempt/5), retrying in 2s..."
  conv_attempt=$((conv_attempt + 1))
  sleep 2
done

if [[ "$SIGNING_MODE" == developer-id ]]; then
  codesign --force --timestamp --sign "$BOTCAMP_DEVELOPER_ID_APPLICATION" "$DMG_CANDIDATE"
  codesign --verify --strict "$DMG_CANDIDATE"
  notarize_and_staple "$DMG_CANDIDATE" dmg
fi
hdiutil verify "$DMG_CANDIDATE"
if [[ "$PREVIEW" != "1" ]]; then
  echo "==> Checking the final read-only installer and signed application..."
  VERIFY_MOUNT="$DMG_ASSETS_DIR/verify"
  mkdir -p "$VERIFY_MOUNT"
  hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$VERIFY_MOUNT" "$DMG_CANDIDATE"
  MOUNT_DEV="$VERIFY_MOUNT"
  test "$(readlink "$VERIFY_MOUNT/Applications")" = /Applications
  cmp "$VERIFY_MOUNT/.VolumeIcon.icns" "$VERIFY_MOUNT/$APP_NAME/Contents/Resources/AppIcon.icns"
  cmp "$VERIFY_MOUNT/.background/background.tiff" "$DMG_BG_TIFF"
  python3 -B "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --verify "$VERIFY_MOUNT/.DS_Store" --app-name "$APP_NAME"
  codesign --verify --deep --strict "$VERIFY_MOUNT/$APP_NAME"
  if [[ "$SIGNING_MODE" == developer-id ]]; then
    xcrun stapler validate "$VERIFY_MOUNT/$APP_NAME"
    spctl --assess --type execute "$VERIFY_MOUNT/$APP_NAME"
  fi
  hdiutil detach "$MOUNT_DEV" -quiet
  MOUNT_DEV=""
fi
# Keep the last verified DMG intact if building or checking its replacement fails.
mv -f "$DMG_CANDIDATE" "$DMG_PATH"
rm -rf "$DMG_RW_PATH" "$DMG_STAGING" "$DMG_ASSETS_DIR"

(
  cd "$OUT_DIR"
  shopt -s nullglob
  checksum_targets=( *.dmg *.tar.gz )
  if (( ${#checksum_targets[@]} > 0 )); then
    shasum -a 256 ${checksum_targets[@]+"${checksum_targets[@]}"} > "SHA256SUMS.txt"
  fi
)

echo "==> Done!"
ls -lh "$DMG_PATH" "$DMG_MOCKUP_PNG" "$OUT_DIR/SHA256SUMS.txt"
cat "$OUT_DIR/SHA256SUMS.txt"
