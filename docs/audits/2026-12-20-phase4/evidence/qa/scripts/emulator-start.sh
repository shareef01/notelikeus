#!/usr/bin/env bash
# Launch the disposable QA AVD `aus_qa_api37` read-only (fresh guest, no snapshot) on emulator-5554.
# Only ever targets the emulator serial; physical phone 520c1f33 is never installed/inspected/modified.
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
SERIAL=emulator-5554
export ANDROID_AVD_HOME=/mnt/dev-data/android-avds
if adb devices | grep -q '520c1f33'; then echo "NOTE: physical 520c1f33 present; never targeted"; fi
adb -s "$SERIAL" get-state >/dev/null 2>&1 && { echo "emulator-5554 already running"; exit 0; }
nohup emulator -avd aus_qa_api37 -read-only -no-snapshot -no-window -gpu swiftshader_indirect -memory 2560 -cores 4 -no-audio -no-boot-anim -port 5554 > "$QA/logs/emulator.log" 2>&1 &
echo $! > "$QA/emulator.pid"
echo "emulator launcher pid=$(cat "$QA/emulator.pid") (waiting for boot)"
adb -s "$SERIAL" wait-for-device
for i in $(seq 1 150); do
  boot="$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')"
  [ "$boot" = "1" ] && break
  sleep 2
done
echo "boot_completed=$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') at $(date -Is)"
adb -s "$SERIAL" shell input keyevent KEYCODE_WAKEUP
adb -s "$SERIAL" shell wm dismiss-keyguard 2>/dev/null || true
adb -s "$SERIAL" shell settings put global window_animation_scale 0
adb -s "$SERIAL" shell settings put global transition_animation_scale 0
adb -s "$SERIAL" shell settings put global animator_duration_scale 0
adb -s "$SERIAL" shell svc power stayon true 2>/dev/null || true
sleep 2
adb devices | sed 's/^/adb: /'
echo "emulator ready $(date -Is)"
