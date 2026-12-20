#!/usr/bin/env bash
# Independent final Playwright matrix on the committed candidate preview (127.0.0.1:4173),
# p4qa stack + Worker 8796. Uses web-p4's reviewed all-8-project config (user-space WebKit 27.2 +
# user-space Edge 155 via launchOptions.executablePath) from the Phase 4 evidence dir.
# Usage: run-matrix.sh <batch-name> <project> [<project> ...]
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
BULK=/mnt/dev-data/archive/notelikeus-p4qa
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
CONFIG="$REPO/docs/audits/2026-12-20-phase4/evidence/web/scripts/pw-p4-browsers.config.cjs"
BATCH="${1:?usage: run-matrix.sh <batch-name> <project>...}"; shift
PROJECTS=("$@")
[ "${#PROJECTS[@]}" -gt 0 ] || { echo "no projects"; exit 2; }
OUT="$BULK/test-results-final-$BATCH"
mkdir -p "$OUT" "$QA/logs"
cd "$REPO/web"
export VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796
export PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4qa/browsers
export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
export P4_EDGE_BIN=/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge
export P4_BASE_URL=http://127.0.0.1:4173
export P4_REPO_DIR="$REPO"
export P4_OUTPUT_DIR="$OUT"
for p in "${PROJECTS[@]}"; do
  ( npx playwright test --config "$CONFIG" --project="$p" --workers="${WORKERS:-1}" --output "$OUT/$p" > "$QA/logs/matrix-$BATCH-$p.log" 2>&1; echo "PROJECT $p exit=$?" >> "$QA/logs/matrix-$BATCH-$p.log" ) &
done
wait
echo "MATRIX_DONE batch=$BATCH $(date -Is)" | tee "$QA/logs/matrix-$BATCH-summary.log"
for p in "${PROJECTS[@]}"; do
  { echo "== $p =="; grep -E "passed|failed|skipped|flaky|PROJECT|Error" "$QA/logs/matrix-$BATCH-$p.log" | tail -6; } | tee -a "$QA/logs/matrix-$BATCH-summary.log"
done
