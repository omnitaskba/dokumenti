#!/bin/bash
# Rebuild XML Viewer and (re)install it to ~/Applications/XML Viewer.app
set -euo pipefail
cd "$(dirname "$0")"

swift build -c release
BIN="$(swift build -c release --show-bin-path)/XMLViewer"

STAGE=".build/XML Viewer.app"
rm -rf "$STAGE"
mkdir -p "$STAGE/Contents/MacOS"
cp "$BIN" "$STAGE/Contents/MacOS/XMLViewer"
cp Info.plist "$STAGE/Contents/Info.plist"
codesign --force --sign - "$STAGE"

DEST="$HOME/Applications/XML Viewer.app"
mkdir -p "$HOME/Applications"
rm -rf "$DEST"
cp -R "$STAGE" "$DEST"
# Register with Launch Services so Finder's "Open With" lists it (does not change any default app).
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST" || true
echo "Installed: $DEST"
