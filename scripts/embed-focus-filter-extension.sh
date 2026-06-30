#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 /path/to/FocusVeil.app" >&2
  exit 2
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_BUNDLE="$1"
APPEX_SOURCE="$ROOT_DIR/src-tauri/target/focus-filter-extension/FocusVeilFocusFilterExtension.appex"
APPEX_NAME="FocusVeilFocusFilterExtension.appex"
PLUGINS_DIR="$APP_BUNDLE/Contents/PlugIns"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"

if [[ ! -d "$APP_BUNDLE/Contents" ]]; then
  echo "Not a macOS .app bundle: $APP_BUNDLE" >&2
  exit 2
fi

"$ROOT_DIR/scripts/build-focus-filter-extension.sh" >/dev/null

mkdir -p "$PLUGINS_DIR"
rm -rf "$PLUGINS_DIR/$APPEX_NAME"
cp -R "$APPEX_SOURCE" "$PLUGINS_DIR/$APPEX_NAME"

/usr/bin/codesign \
  --force \
  --sign "$SIGN_IDENTITY" \
  --entitlements "$ROOT_DIR/src-tauri/macos/FocusVeilFocusFilterExtension/FocusVeilFocusFilterExtension.entitlements" \
  --timestamp=none \
  "$PLUGINS_DIR/$APPEX_NAME"

/usr/bin/codesign \
  --force \
  --sign "$SIGN_IDENTITY" \
  --timestamp=none \
  "$APP_BUNDLE"

/usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

echo "Embedded $APPEX_NAME into $APP_BUNDLE"
echo "If macOS accepts the local signature, launch the app once, then check System Settings -> Focus -> Focus Filters."
