#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="${BOTCAMP_RELEASE_VERSION:-1.0.0}"
ARCH="$(uname -m)"
OUT_DIR="$REPO_ROOT/out/release"
APP_NAME="BotCamp.app"
APP_BUNDLE="$OUT_DIR/$APP_NAME"
DMG_STAGING="$OUT_DIR/dmg-staging"
DMG_FILENAME="BotCamp-${VERSION}-macos-${ARCH}.dmg"
DMG_PATH="$OUT_DIR/$DMG_FILENAME"
SWIFT_MODULE_CACHE="${TMPDIR:-/tmp}/botcamp-swift-module-cache"

if [[ "${BOTCAMP_FINALIZE_ONLY:-0}" != "1" ]]; then
  if [[ "${BOTCAMP_SKIP_BUILD:-0}" != "1" ]]; then
    echo "==> [1/6] Building all BotCamp workspaces..."
    pnpm build
  else
    echo "==> [1/6] Reusing existing workspace build outputs..."
  fi

  echo "==> [2/6] Preparing clean $APP_NAME bundle structure..."
  rm -rf "$APP_BUNDLE" "$DMG_STAGING" "$DMG_PATH"
  mkdir -p \
    "$APP_BUNDLE/Contents/MacOS" \
    "$APP_BUNDLE/Contents/Resources" \
    "$SWIFT_MODULE_CACHE"

  sed "s/__BOTCAMP_VERSION__/${VERSION}/g" \
    "$REPO_ROOT/desktop/macos/Info.plist" \
    > "$APP_BUNDLE/Contents/Info.plist"

  echo "==> [3/6] Generating Retina AppIcon.icns..."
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

  echo "==> [4/6] Compiling native macOS BotCamp launcher (Cocoa + WebKit)..."
  swiftc -O \
    -swift-version 5 \
    -module-cache-path "$SWIFT_MODULE_CACHE" \
    -framework Cocoa \
    -framework WebKit \
    -framework Security \
    "$REPO_ROOT/desktop/macos/BotCampMain.swift" \
    -o "$APP_BUNDLE/Contents/MacOS/BotCamp"
  chmod 755 "$APP_BUNDLE/Contents/MacOS/BotCamp"

  echo "==> [5/6] Staging embedded Node 24 runtime and production services..."
  NODE_BIN_PATH="$(command -v node)"
  node "$REPO_ROOT/scripts/stage-desktop-runtime.ts" "$APP_BUNDLE/Contents/Resources" "$NODE_BIN_PATH"

  echo "==> Ad-hoc code signing $APP_NAME for Apple Silicon execution..."
  codesign --force --sign - "$APP_BUNDLE/Contents/Resources/runtime/bin/node"
  codesign --force --deep --sign - "$APP_BUNDLE"
  codesign --verify --deep --strict "$APP_BUNDLE"
fi

if [[ "${BOTCAMP_STAGE_ONLY:-0}" == "1" ]]; then
  echo "==> Staged and signed $APP_BUNDLE (skipping self-test & DMG finalize)."
  exit 0
fi

echo "==> Running standalone $APP_NAME self-test..."
SELF_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-app-selftest.XXXXXX")"
trap 'rm -rf "$SELF_TEST_DIR"' EXIT
BOTCAMP_DESKTOP_DATA_DIR="$SELF_TEST_DIR" "$APP_BUNDLE/Contents/MacOS/BotCamp" --self-test

echo "==> [6/6] Packaging compressed macOS Disk Image ($DMG_FILENAME)..."
mkdir -p "$DMG_STAGING"
cp -R "$APP_BUNDLE" "$DMG_STAGING/$APP_NAME"
ln -s /Applications "$DMG_STAGING/Applications"

cat > "$DMG_STAGING/首次打开说明 (ReadMe).txt" <<'EOF'
BotCamp macOS 桌面版安装与首次打开说明
======================================

1. 安装：
   将「BotCamp.app」直接拖入右侧「Applications（应用程序）」文件夹。

2. 首次打开提示（macOS 未公证开源应用标准步骤）：
   由于本发行版为开源构建包，首次双击若弹出“无法验证开发者 / 未打开”提示：
   - 方法 A：在「访达 -> 应用程序」中按住 Control 键（或右键）点击「BotCamp.app」，选择「打开」；或前往「系统设置 -> 隐私与安全性」底部点击「仍要打开」。
   - 方法 B：打开终端执行一行命令解除隔离属性后即可直接双击打开：
     xattr -cr /Applications/BotCamp.app

3. 本地数据位置：
   所有会话、圈子与配置默认保存在本机：
   ~/Library/Application Support/BotCamp/
EOF

hdiutil create \
  -volname "BotCamp" \
  -srcfolder "$DMG_STAGING" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$DMG_PATH"

rm -rf "$DMG_STAGING"

(
  cd "$OUT_DIR"
  shasum -a 256 "$DMG_FILENAME" > "SHA256SUMS.txt"
)

echo "==> Done!"
ls -lh "$DMG_PATH" "$OUT_DIR/SHA256SUMS.txt"
cat "$OUT_DIR/SHA256SUMS.txt"
