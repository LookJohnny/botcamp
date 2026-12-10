#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="${BOTCAMP_RELEASE_VERSION:-1.6.3}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid BOTCAMP_RELEASE_VERSION: '$VERSION'" >&2
  exit 1
fi

ARCH="$(uname -m)"
OUT_DIR="$REPO_ROOT/out/release"
APP_NAME="BotCamp.app"
APP_BUNDLE="$OUT_DIR/$APP_NAME"
DMG_ASSETS_DIR="$OUT_DIR/.dmg-assets"
DMG_BG_TIFF="$DMG_ASSETS_DIR/background.tiff"
DMG_MOCKUP_PNG="$OUT_DIR/dmg-installer-mockup.png"
DMG_STAGING="$OUT_DIR/dmg-staging"
DMG_RW_PATH="$OUT_DIR/BotCamp-${VERSION}-macos-${ARCH}-rw.dmg"
DMG_FILENAME="BotCamp-${VERSION}-macos-${ARCH}.dmg"
DMG_PATH="$OUT_DIR/$DMG_FILENAME"
SWIFT_MODULE_CACHE="${TMPDIR:-/tmp}/botcamp-swift-module-cache"

MOUNT_DEV=""
SELF_TEST_DIR=""
RO_APP_DIR=""

cleanup_all() {
  if [[ -n "$MOUNT_DEV" ]]; then
    hdiutil detach "$MOUNT_DEV" -quiet 2>/dev/null || hdiutil detach "$MOUNT_DEV" -force 2>/dev/null || true
    MOUNT_DEV=""
  fi
  if [[ -n "$RO_APP_DIR" && -d "$RO_APP_DIR" ]]; then
    chmod -R u+w "$RO_APP_DIR" 2>/dev/null || true
    rm -rf "$RO_APP_DIR"
  fi
  if [[ -n "$SELF_TEST_DIR" && -d "$SELF_TEST_DIR" ]]; then
    rm -rf "$SELF_TEST_DIR"
  fi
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
  if [[ "${BOTCAMP_SKIP_BUILD:-0}" != "1" ]]; then
    echo "==> [1/7] Building all BotCamp workspaces..."
    pnpm build
  else
    echo "==> [1/7] Reusing existing workspace build outputs..."
  fi

  echo "==> [2/7] Preparing clean $APP_NAME bundle structure..."
  rm -rf "$APP_BUNDLE" "$DMG_STAGING" "$DMG_RW_PATH" "$DMG_PATH"
  mkdir -p \
    "$APP_BUNDLE/Contents/MacOS" \
    "$APP_BUNDLE/Contents/Resources" \
    "$SWIFT_MODULE_CACHE"

  sed "s|__BOTCAMP_VERSION__|${VERSION}|g" \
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

  echo "==> Inside-out ad-hoc code signing $APP_NAME for Apple Silicon execution..."
  while IFS= read -r -d '' nested_macho; do
    codesign --force --sign - "$nested_macho"
  done < <(find "$APP_BUNDLE/Contents/Resources/app" -type f \( -name "*.node" -o -name "*.dylib" \) -print0)
  codesign --force --sign - "$APP_BUNDLE/Contents/Resources/runtime/bin/node"
  codesign --force --sign - "$APP_BUNDLE/Contents/MacOS/BotCamp"
  codesign --force --sign - "$APP_BUNDLE"
  codesign --verify --deep --strict "$APP_BUNDLE"
fi

if [[ "${BOTCAMP_STAGE_ONLY:-0}" == "1" ]]; then
  echo "==> Staged and signed $APP_BUNDLE (skipping self-test & DMG finalize)."
  exit 0
fi

if [[ ! -f "$DMG_BG_TIFF" ]]; then
  render_dmg_visual_assets
fi

echo "==> [6/7] Running .DS_Store B-Tree self-test and standalone $APP_NAME self-test..."
python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --self-test

SELF_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-app-selftest.XXXXXX")"
RO_APP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-ro-bundle.XXXXXX")"
cp -R "$APP_BUNDLE" "$RO_APP_DIR/$APP_NAME"
chmod -R a-w "$RO_APP_DIR/$APP_NAME"
BOTCAMP_DESKTOP_DATA_DIR="$SELF_TEST_DIR" "$RO_APP_DIR/$APP_NAME/Contents/MacOS/BotCamp" --self-test

echo "==> [7/7] Packaging Grok-style Drag-to-Applications Disk Image ($DMG_FILENAME)..."
rm -rf "$DMG_STAGING" "$DMG_RW_PATH" "$DMG_PATH"
mkdir -p "$DMG_STAGING/.background"

# Only BotCamp.app and Applications appear in the window (Gatekeeper footnote is baked into background.tiff)
cp -R "$APP_BUNDLE" "$DMG_STAGING/$APP_NAME"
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

# Detach any leftover /Volumes/BotCamp mount from prior interrupted builds
if [[ -d "/Volumes/BotCamp" ]]; then
  hdiutil detach "/Volumes/BotCamp" -force 2>/dev/null || true
fi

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

ATTACH_OUTPUT="$(hdiutil attach -readwrite -noverify -noautoopen "$DMG_RW_PATH")"
MOUNT_DEV="$(printf '%s\n' "$ATTACH_OUTPUT" | awk '/^\/dev\/disk/ { print $1; exit }')"
MOUNT_DIR="$(printf '%s\n' "$ATTACH_OUTPUT" | sed -n 's/.*\(\/Volumes\/.*\)$/\1/p' | head -n 1)"

if [[ -z "$MOUNT_DEV" || -z "$MOUNT_DIR" || ! -d "$MOUNT_DIR" ]]; then
  echo "Failed to determine mounted volume path from hdiutil attach output:" >&2
  echo "$ATTACH_OUTPUT" >&2
  exit 1
fi

echo "==> Customizing mounted volume at $MOUNT_DIR ($MOUNT_DEV)..."
hide_dmg_metadata "$MOUNT_DIR"

# If GUI Finder responds within 8s, apply live Finder AppleScript layout first
MOUNT_VOL_NAME="$(basename "$MOUNT_DIR")"
python3 - "$MOUNT_VOL_NAME" "$MOUNT_DIR/.background/background.tiff" "$APP_NAME" <<'PYEOF' || true
import subprocess
import sys

vol_name, bg_posix, app_name = sys.argv[1], sys.argv[2], sys.argv[3]
applescript = f'''
tell application "Finder"
  tell disk "{vol_name}"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {{180, 160, 840, 608}}
    set viewOpts to the icon view options of container window
    set arrangement of viewOpts to not arranged
    set icon size of viewOpts to 120
    set text size of viewOpts to 13
    set background picture of viewOpts to POSIX file "{bg_posix}"
    set position of item "{app_name}" of container window to {{180, 210}}
    set position of item "Applications" of container window to {{480, 210}}
    close
    update without registering applications
  end tell
end tell
'''
try:
    subprocess.run(
        ["/usr/bin/osascript", "-e", applescript],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=8.0,
        check=False,
    )
except Exception:
    pass
PYEOF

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

python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" "${DSSTORE_ARGS[@]}"
python3 "$REPO_ROOT/desktop/macos/write_dmg_dsstore.py" --verify "$MOUNT_DIR/.DS_Store" --app-name "$APP_NAME"

hide_dmg_metadata "$MOUNT_DIR"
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

conv_attempt=1
until hdiutil convert \
  "$DMG_RW_PATH" \
  -format UDZO \
  -imagekey zlib-level=9 \
  -ov \
  -o "$DMG_PATH"; do
  if (( conv_attempt >= 5 )); then
    echo "hdiutil convert (UDZO) failed after 5 attempts" >&2
    exit 1
  fi
  echo "hdiutil convert transient busy error (attempt $conv_attempt/5), retrying in 2s..."
  conv_attempt=$((conv_attempt + 1))
  sleep 2
done

rm -rf "$DMG_RW_PATH" "$DMG_STAGING" "$DMG_ASSETS_DIR"

(
  cd "$OUT_DIR"
  shopt -s nullglob
  checksum_targets=( *.dmg *.tar.gz )
  if (( ${#checksum_targets[@]} > 0 )); then
    shasum -a 256 "${checksum_targets[@]}" > "SHA256SUMS.txt"
  fi
)

echo "==> Done!"
ls -lh "$DMG_PATH" "$DMG_MOCKUP_PNG" "$OUT_DIR/SHA256SUMS.txt"
cat "$OUT_DIR/SHA256SUMS.txt"
