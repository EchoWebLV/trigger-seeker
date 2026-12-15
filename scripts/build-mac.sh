#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
app='../Pings.app'
dest="$app/Contents"
cache='node_modules/.cache/pings'
mkdir -p "$dest/MacOS" "$dest/Resources" "$cache"
node scripts/icons.mjs "$cache/Pings.iconset"
iconutil -c icns "$cache/Pings.iconset" -o "$dest/Resources/Pings.icns"
cp desktop/mac/Info.plist "$dest/"
cp public/pings-symbol.svg "$dest/Resources/"
clang -fobjc-arc -framework AppKit -framework Foundation -Wall -O2 desktop/mac/Launcher.m -o "$dest/MacOS/Pings"
codesign --force --sign - "$app"
codesign --verify "$app"
