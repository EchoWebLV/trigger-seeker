#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
export PATH="$PATH:/opt/homebrew/bin:/opt/homebrew/share/android-commandlinetools/platform-tools:$HOME/Library/Android/sdk/platform-tools"
if ! command -v adb >/dev/null; then
  echo 'Install Android SDK Platform Tools and reopen this helper.'
  exit 1
fi
if ! adb -d get-state 2>/dev/null | grep -q '^device$'; then
  echo 'Connect one USB phone, enable USB debugging and accept this computer on the phone.'
  exit 1
fi
apk=../Trigger-Seeker.apk
if [[ ! -f "$apk" ]]; then apk=Trigger-Seeker.apk; fi
if [[ ! -f "$apk" ]]; then
  echo 'Put the signed Trigger-Seeker.apk next to this project folder first.'
  exit 1
fi
if ! adb -d install -r "$apk"; then
  echo 'Android could not install this release. An earlier debug build has a different signature. Preserve any guest data before deciding whether to remove it.'
  exit 1
fi
adb -d shell am start -n app.trigger.seeker/.MainActivity
echo 'Trigger is installed. You can unplug your phone. The release connects over HTTPS.'
