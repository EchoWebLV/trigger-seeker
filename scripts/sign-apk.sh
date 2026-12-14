#!/usr/bin/env bash
# Use a private PKCS12 keystore whose key and store passwords match.
set -euo pipefail
: "${ANDROID_HOME:?Set the Android SDK path}"
: "${TRIGGER_STORE:?Set an absolute path to the release PKCS12 keystore}"
: "${TRIGGER_PASS:?Set an absolute path to the private password file}"
src="seeker/app/build/outputs/apk/release/app-release-unsigned.apk"
target="${1:-Trigger-Seeker.apk}"
tools="$ANDROID_HOME/build-tools/${BUILD_TOOLS:-36.0.0}"
"$tools/zipalign" -c -P 16 4 "$src"
"$tools/apksigner" sign --ks "$TRIGGER_STORE" --ks-key-alias "${TRIGGER_ALIAS:-trigger}" \
  --ks-pass "file:$TRIGGER_PASS" --v4-signing-enabled false --out "$target" "$src"
"$tools/apksigner" verify --verbose --print-certs "$target"
"$tools/aapt" dump badging "$target" | sed -n '1p'
shasum -a 256 "$target"
