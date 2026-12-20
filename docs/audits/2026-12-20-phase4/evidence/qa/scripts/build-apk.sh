#!/usr/bin/env bash
# Build the QA-configured debug APK from the committed final candidate worktree only.
# Points at the isolated p4qa stack/Worker via the host LAN address (Phase 3 verified LAN is
# reachable from the emulator; 10.0.2.2 is optional). No local.properties in the worktree.
set -euo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
BULK=/mnt/dev-data/archive/notelikeus-p4qa
QA=/tmp/notelikeus-phase4-qa
WT="$BULK/candidate-worktree"
ANON_KEY="${QA_ANON_KEY:-$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')}"
SHA="$(git -C "$WT" rev-parse HEAD)"
DIRTY="$(git -C "$WT" status --porcelain | grep -v '^?? workers/attachments/node_modules$' || true)"
[ -z "$DIRTY" ] || { echo "candidate worktree dirty:"; echo "$DIRTY"; exit 1; }
[ -n "$ANON_KEY" ] || { echo "missing ANON_KEY"; exit 1; }
QA_HOST="${QA_API_HOST:-192.168.2.174}"
export NOTELIKEUS_SUPABASE_URL="http://${QA_HOST}:62326"
export NOTELIKEUS_SUPABASE_ANON_KEY="$ANON_KEY"
export NOTELIKEUS_ATTACHMENTS_WORKER_URL="http://${QA_HOST}:8796"
export NOTELIKEUS_CAPTCHA_PAGE_URL=""
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-/mnt/dev-data/archive/gradle-cache}"
LOG="$QA/logs/android-apk-build.log"
echo "=== QA APK build from committed tree $SHA $(date -Is) ===" | tee "$LOG"
echo "env: SUPABASE_URL=$NOTELIKEUS_SUPABASE_URL WORKER_URL=$NOTELIKEUS_ATTACHMENTS_WORKER_URL CAPTCHA='${NOTELIKEUS_CAPTCHA_PAGE_URL}' host=$QA_HOST" | tee -a "$LOG"
cd "$WT"
if ! ./gradlew --offline --console=plain :androidApp:assembleDebug :androidApp:processDebugMainManifest :androidApp:processReleaseMainManifest >> "$LOG" 2>&1; then
  echo "offline build failed; retrying online" | tee -a "$LOG"
  ./gradlew --console=plain :androidApp:assembleDebug :androidApp:processDebugMainManifest :androidApp:processReleaseMainManifest >> "$LOG" 2>&1
fi
APK="$WT/androidApp/build/outputs/apk/debug/androidApp-debug.apk"
[ -f "$APK" ] || { echo "APK missing at $APK"; exit 1; }
OUT="$BULK/apk/qa-candidate-${SHA:0:8}.apk"
mkdir -p "$BULK/apk"
cp -f "$APK" "$OUT"
mkdir -p "$QA/evidence/android"
sha256sum "$OUT" | tee "$QA/evidence/android/apk-hash.txt"
ls -l "$OUT" | tee -a "$QA/evidence/android/apk-hash.txt"
{
  echo "candidate_sha=$SHA"
  echo "built_at=$(date -Is)"
  echo "apk=$OUT"
  echo "version_metadata=$(cat "$WT/androidApp/build/outputs/apk/debug/output-metadata.json")"
  echo "--- generated BuildConfig (composeApp debug) ---"
  find "$WT/composeApp/build/generated" -name 'BuildConfig.java' -path '*debug*' -exec sh -c 'echo "## $1"; grep -E "NOTELIKEUS_|BUILD_TYPE|VERSION_NAME" "$1" || true' _ {} \;
} | tee "$QA/evidence/android/apk-buildconfig.txt"
if grep -rq '54326\|58326\|ddxmubeaeeomureolvbu\|notelikeus.supabase.co' "$WT/composeApp/build/generated" 2>/dev/null; then
  echo "FAIL: generated BuildConfig references production/local-owner targets"; exit 1
fi
echo "APK ready: $OUT"
