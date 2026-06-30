#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$ROOT_DIR/src-tauri/macos/FocusVeilFocusFilterExtension"
BUILD_DIR="$ROOT_DIR/src-tauri/target/focus-filter-extension"
APPEX_NAME="FocusVeilFocusFilterExtension.appex"
APPEX_DIR="$BUILD_DIR/$APPEX_NAME"
BIN_NAME="FocusVeilFocusFilterExtension"
CONST_VALUES_FILE="$BUILD_DIR/$BIN_NAME.constvalues"
CONST_PROTOCOLS_FILE="$BUILD_DIR/appintents-const-protocols.json"
DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
ARCH="${ARCH:-arm64}"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"
TOOLCHAIN_DIR="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain"
SDK_ROOT="$(xcrun --sdk macosx --show-sdk-path)"
METADATA_PROCESSOR="$TOOLCHAIN_DIR/usr/bin/appintentsmetadataprocessor"

rm -rf "$APPEX_DIR"
mkdir -p "$APPEX_DIR/Contents/MacOS" "$APPEX_DIR/Contents/Resources" "$BUILD_DIR"

cat > "$CONST_PROTOCOLS_FILE" <<'JSON'
["AppIntent","EntityQuery","AppEntity","TransientEntity","AppEnum","AppShortcutProviding","AppShortcutsProvider","AnyResolverProviding","AppIntentsPackage","DynamicOptionsProvider","SetFocusFilterIntent"]
JSON

xcrun swiftc \
  -parse-as-library \
  -target "$ARCH-apple-macos$DEPLOYMENT_TARGET" \
  -module-name "$BIN_NAME" \
  -whole-module-optimization \
  -emit-const-values \
  -emit-const-values-path "$CONST_VALUES_FILE" \
  -Xfrontend -const-gather-protocols-file \
  -Xfrontend "$CONST_PROTOCOLS_FILE" \
  -Osize \
  -framework AppIntents \
  -framework Foundation \
  "$EXT_DIR/FocusVeilFocusFilter.swift" \
  -o "$APPEX_DIR/Contents/MacOS/$BIN_NAME"

cp "$EXT_DIR/Info.plist" "$APPEX_DIR/Contents/Info.plist"

/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $BIN_NAME" "$APPEX_DIR/Contents/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string $BIN_NAME" "$APPEX_DIR/Contents/Info.plist"

"$METADATA_PROCESSOR" \
  --output "$APPEX_DIR/Contents/Resources" \
  --target-triple "$ARCH-apple-macos$DEPLOYMENT_TARGET" \
  --module-name "$BIN_NAME" \
  --toolchain-dir "$TOOLCHAIN_DIR" \
  --sdk-root "$SDK_ROOT" \
  --platform-family macOS \
  --deployment-target "$DEPLOYMENT_TARGET" \
  --binary-file "$APPEX_DIR/Contents/MacOS/$BIN_NAME" \
  --source-files "$EXT_DIR/FocusVeilFocusFilter.swift" \
  --swift-const-vals "$CONST_VALUES_FILE" \
  --compile-time-extraction \
  --legacy-extraction \
  --force

/usr/bin/codesign \
  --force \
  --sign "$SIGN_IDENTITY" \
  --entitlements "$EXT_DIR/FocusVeilFocusFilterExtension.entitlements" \
  --timestamp=none \
  "$APPEX_DIR"

/usr/bin/codesign --verify --deep --strict --verbose=2 "$APPEX_DIR"

echo "$APPEX_DIR"
echo "Embed target inside an app bundle at: FocusVeil.app/Contents/PlugIns/$APPEX_NAME"
