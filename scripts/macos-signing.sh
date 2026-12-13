# Sourced by build-macos-dmg.sh. Never select production signing based on
# certificate availability, a CI event, the version or a tag alone.
configure_macos_signing() {
  SIGNING_MODE="${BOTCAMP_MACOS_SIGNING:-adhoc}"
  case "$SIGNING_MODE" in
    adhoc) return 0 ;;
    developer-id) ;;
    *) echo "Unknown BOTCAMP_MACOS_SIGNING mode" >&2; return 1 ;;
  esac
  local commit
  commit="$(git rev-parse --verify HEAD)"
  if [[ -z "$commit" || "${BOTCAMP_MACOS_SIGNING_APPROVAL:-}" != "sign-and-notarize:$VERSION:$commit" ]]; then
    echo "Explicit approval to sign and submit this version and commit to Apple is required." >&2
    return 1
  fi
  if [[ "$PREVIEW" != 0 || "${BOTCAMP_STAGE_ONLY:-0}" != 0 || "${BOTCAMP_FINALIZE_ONLY:-0}" != 0 || "${BOTCAMP_SKIP_BUILD:-0}" != 0 ]]; then
    echo "Developer ID signing requires a complete build and verification." >&2
    return 1
  fi
  if [[ ! "${BOTCAMP_DEVELOPER_ID_APPLICATION:-}" =~ ^Developer\ ID\ Application:\ .+\ \([A-Z0-9]{10}\)$ || -z "${BOTCAMP_NOTARY_PROFILE:-}" ]]; then
    echo "Configure the approved Developer ID Application identity and notarization keychain profile." >&2
    return 1
  fi
  if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
    echo "Developer ID signing requires an Apple Silicon Mac." >&2
    return 1
  fi
  local changes
  changes="$(git status --porcelain)"
  if [[ -n "$changes" || -z "${BOTCAMP_MACOS_OUT_DIR:-}" || -L "$OUT_DIR" || ( -e "$OUT_DIR" && ! -d "$OUT_DIR" ) ]]; then
    echo "Use a clean checkout and a fresh BOTCAMP_MACOS_OUT_DIR." >&2
    return 1
  fi
  mkdir -p "$OUT_DIR"
  local existing
  existing="$(find "$OUT_DIR" -mindepth 1 -maxdepth 1 -print -quit)"
  if [[ -n "$existing" ]]; then
    echo "The Developer ID output directory must be empty." >&2
    return 1
  fi
}

sign_macos_code() {
  local file="$1"
  if [[ "$SIGNING_MODE" == adhoc ]]; then
    codesign --force --sign - "$file"
    return
  fi
  local args=(--force --timestamp --options runtime --sign "$BOTCAMP_DEVELOPER_ID_APPLICATION")
  if [[ "$file" == "$APP_BUNDLE/Contents/Resources/runtime/bin/node" ]]; then
    args+=(--entitlements desktop/macos/node-entitlements.plist)
  fi
  codesign "${args[@]}" "$file"
  codesign --verify --strict "$file"
}

# Save the local notarization receipts outside the distributed files.
notarize_and_staple() {
  local item="$1" upload="$1" kind="$2"
  local result="$OUT_DIR/notary-$kind.plist"
  if [[ "$kind" == app ]]; then
    upload="$DMG_ASSETS_DIR/BotCamp.zip"
    ditto -c -k --keepParent "$item" "$upload"
  fi
  xcrun notarytool submit "$upload" --keychain-profile "$BOTCAMP_NOTARY_PROFILE" \
    --wait --output-format plist > "$result"
  if [[ "$(plutil -extract status raw "$result")" != Accepted ]]; then
    echo "Apple did not accept the $kind. Check the local notarization receipt." >&2
    return 1
  fi
  xcrun stapler staple "$item"
  xcrun stapler validate "$item"
  codesign --verify --deep --strict "$item"
  if [[ "$kind" == app ]]; then
    spctl --assess --type execute "$item"
  else
    spctl --assess --type open --context context:primary-signature "$item"
  fi
}
