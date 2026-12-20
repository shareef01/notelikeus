#!/usr/bin/env bash
# Build the QA-configured debug APK from the committed candidate worktree only.
# Points at the isolated p3qa stack/Worker through the emulator host alias 10.0.2.2.
set -euo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
BULK=/mnt/dev-data/archive/notelikeus-p3qa
QA=/tmp/notelikeus-phase3-qa
WT="$BULK/candidate-worktree"
ANON_KEY="${QA_ANON_KEY:-$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')}"
SHA="$(git -C "$WT" rev-parse HEAD)"
DIRTY="$(git -C "$WT" status --porcelain | grep -v '^?? workers/attachments/node_modules$' || true)"
[ -z "$DIRTY" ] || { echo "candidate worktree dirty:"; echo "$DIRTY"; exit 1; }

export NOTELIKEUS_SUPABASE_URL=http://10.0.2.2:56326
export NOTELIKEUS_SUPABASE_ANON_KEY="$ANON_KEY"
export NOTELIKEUS_ATTACHMENTS_WORKER_URL=http://10.0.2.2:8788
# No local.properties in the candidate worktree: do not inherit the owner's captcha/prod values.
export NOTELIKEUS_CAPTCHA_PAGE_URL=""

LOG="$QA/logs/android-apk-build.log"
echo "=== QA APK build from committed tree $SHA $(date -Is) ===" | tee "$LOG"
echo "env: SUPABASE_URL=$NOTELIKEUS_SUPABASE_URL WORKER_URL=$NOTELIKEUS_ATTACHMENTS_WORKER_URL CAPTCHA='${NOTELIKEUS_CAPTCHA_PAGE_URL}'" | tee -a "$LOG"
cd "$WT"
if ! ./gradlew --offline --console=plain :androidApp:assembleDebug >> "$LOG" 2>&1; then
  echo "offline build failed; retrying online" | tee -a "$LOG"
  ./gradlew --console=plain :androidApp:assembleDebug >> "$LOG" 2>&1
fi
APK="$WT/androidApp/build/outputs/apk/debug/androidApp-debug.apk"
[ -f "$APK" ] || { echo "APK missing at $APK"; exit 1; }
OUT="$BULK/apk/qa-candidate-${SHA:0:8}.apk"
cp -f "$APK" "$OUT"
sha256sum "$OUT" | tee "$QA/evidence/apk-hash.txt"
ls -l "$OUT" | tee -a "$QA/evidence/apk-hash.txt"
{
  echo "candidate_sha=$SHA"
  echo "built_at=$(date -Is)"
  echo "apk=$OUT"
  echo "version_metadata=$(cat "$WT/androidApp/build/outputs/apk/debug/output-metadata.json")"
  echo "--- generated BuildConfig (composeApp debug) ---"
  find "$WT/composeApp/build/generated" -name 'BuildConfig.java' -path '*debug*' -exec sh -c 'echo "## $1"; grep -E "NOTELIKEUS_|BUILD_TYPE|VERSION_NAME" "$1" || true' _ {} \;
} | tee "$QA/evidence/apk-buildconfig.txt"
# Never leave a production-pointing artifact in the candidate outputs.
if grep -rq '54326\|ddxmubeaeeomureolvbu\|notelikeus.supabase.co' "$WT/composeApp/build/generated" 2>/dev/null; then
  echo "FAIL: generated BuildConfig references production/local-owner targets"; exit 1
fi
echo "APK ready: $OUT"
