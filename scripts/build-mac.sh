#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest='../Trigger.app/Contents'
cache='node_modules/.cache/trigger'
mkdir -p "$dest/MacOS" "$dest/Resources" "$cache"
node scripts/icons.mjs "$cache/Trigger.iconset"
iconutil -c icns "$cache/Trigger.iconset" -o "$dest/Resources/Trigger.icns"
cp desktop/mac/Info.plist "$dest/"
clang -fobjc-arc -framework AppKit -framework Foundation -Wall -O2 desktop/mac/Launcher.m -o "$dest/MacOS/Trigger"
codesign --force --sign - ../Trigger.app
codesign --verify ../Trigger.app
