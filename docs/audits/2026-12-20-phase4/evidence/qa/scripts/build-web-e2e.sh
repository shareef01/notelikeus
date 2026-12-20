#!/usr/bin/env bash
# Build the e2e web bundle from the committed candidate worktree, pointed only at the p4qa stack
# (62326) and local Worker (8796). Verifies the emitted bundle and records SHA-256 hashes.
set -euo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
BULK=/mnt/dev-data/archive/notelikeus-p4qa
QA=/tmp/notelikeus-phase4-qa
WT="$BULK/candidate-worktree"
ANON_KEY="${QA_ANON_KEY:-$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')}"
SHA="$(git -C "$WT" rev-parse HEAD)"
DIRTY="$(git -C "$WT" status --porcelain | grep -v '^?? workers/attachments/node_modules$' || true)"
[ -z "$DIRTY" ] || { echo "candidate worktree dirty:"; echo "$DIRTY"; exit 1; }
echo "=== e2e build from committed tree $SHA $(date -Is) ===" | tee "$QA/logs/web-e2e-candidate-build.log"
(cd "$WT/web" && VITE_E2E=1 VITE_SUPABASE_URL=http://127.0.0.1:62326 VITE_SUPABASE_ANON_KEY="$ANON_KEY" VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796 npx vite build --mode e2e --outDir dist-e2e) >> "$QA/logs/web-e2e-candidate-build.log" 2>&1
DIST="$WT/web/dist-e2e"

# Bundle content checks: the isolated stack/Worker only, never stage 54326 or production.
echo "--- bundle hash + target verification ---"
sha256sum "$DIST/index.html" "$DIST/sw.js" | tee "$QA/evidence/web-e2e-hashes.txt"
{
  echo "candidate_sha=$SHA"
  echo "built_at=$(date -Is)"
  echo "dist=$DIST"
  for needle in 62326 8796 54326 8787; do
    echo "occurrences($needle)=$(grep -roh "$needle" "$DIST" 2>/dev/null | wc -l)"
  done
  echo "occurrences(https://ddxmubeaeeomureolvbu.supabase.co)=$(grep -roh 'ddxmubeaeeomureolvbu' "$DIST" 2>/dev/null | wc -l)"
  echo "occurrences(notelikeus-dev.pages.dev)=$(grep -roh 'notelikeus-dev.pages.dev' "$DIST" 2>/dev/null | wc -l)"
} | tee "$QA/evidence/web-e2e-targets.txt"
if ! grep -q '62326' "$DIST/index.html" && ! grep -rq '62326' "$DIST/assets" 2>/dev/null; then
  echo "FAIL: bundle does not reference 62326"; exit 1
fi
if grep -rq '54326' "$DIST" 2>/dev/null; then echo "FAIL: bundle contains 54326"; exit 1; fi
if grep -rq 'ddxmubeaeeomureolvbu' "$DIST" 2>/dev/null; then echo "FAIL: bundle contains production host"; exit 1; fi
echo "web e2e bundle verified at $DIST"
