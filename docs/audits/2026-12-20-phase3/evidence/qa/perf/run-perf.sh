#!/usr/bin/env bash
# Back-to-back performance probe on a quiet host: baseline build bcc491e2 vs final build 0ad1445e.
# Both bundles are `vite build --mode e2e` builds of the committed trees, served by the same static
# server type on loopback (baseline :4181, final :4180), guest mode, same perf-qa2.mjs probe.
set -uo pipefail
QA=/tmp/notelikeus-phase3-qa
BULK=/mnt/dev-data/archive/notelikeus-p3qa
PERF_DIR="$QA/perf"
mkdir -p "$PERF_DIR" "$QA/logs"
# verify served hashes first
BASE_INDEX=$(sha256sum "$BULK/web-dist-baseline-bcc491e2/index.html" | cut -d' ' -f1)
FINAL_INDEX=$(sha256sum "$BULK/web-worktree/web/dist-e2e/index.html" | cut -d' ' -f1)
echo "baseline index sha256=$BASE_INDEX" | tee "$QA/logs/perf-run.log"
echo "final    index sha256=$FINAL_INDEX" | tee -a "$QA/logs/perf-run.log"
mkdir -p "$BULK/serve-baseline" "$BULK/serve-final"
ln -sfn "$BULK/web-dist-baseline-bcc491e2" "$BULK/serve-baseline/current"
ln -sfn "$BULK/web-worktree/web/dist-e2e" "$BULK/serve-final/current"
cd "$QA/scripts"
node qa2-static-server.mjs 4181 "$BULK/serve-baseline" > "$QA/logs/perf-static-baseline.log" 2>&1 &
BASE_PID=$!
node qa2-static-server.mjs 4180 "$BULK/serve-final" > "$QA/logs/perf-static-final.log" 2>&1 &
FINAL_PID=$!
trap 'kill $BASE_PID $FINAL_PID 2>/dev/null || true' EXIT
sleep 1
got_b=$(curl -sS -m 5 http://127.0.0.1:4181/ | sha256sum | cut -d' ' -f1)
got_f=$(curl -sS -m 5 http://127.0.0.1:4180/ | sha256sum | cut -d' ' -f1)
echo "served baseline=$got_b final=$got_f" | tee -a "$QA/logs/perf-run.log"
[ "$got_b" = "$BASE_INDEX" ] || { echo "FAIL baseline served hash"; exit 1; }
[ "$got_f" = "$FINAL_INDEX" ] || { echo "FAIL final served hash"; exit 1; }
# Alternating runs: baseline, final, baseline, final (quiet host, sequential).
for round in 1; do
  PERF_URL=http://127.0.0.1:4181 PERF_LABEL="baseline-bcc491e2-r$round" PERF_OUT="$PERF_DIR/perf-baseline-bcc491e2-r$round.json" \
    node perf-qa2.mjs >> "$QA/logs/perf-run.log" 2>&1
  echo "baseline r$round exit=$?" >> "$QA/logs/perf-run.log"
  PERF_URL=http://127.0.0.1:4180 PERF_LABEL="final-0ad1445e-r$round" PERF_OUT="$PERF_DIR/perf-final-0ad1445e-r$round.json" \
    node perf-qa2.mjs >> "$QA/logs/perf-run.log" 2>&1
  echo "final r$round exit=$?" >> "$QA/logs/perf-run.log"
done
echo "PERF_DONE $(date -Is)" >> "$QA/logs/perf-run.log"
ls -la "$PERF_DIR" >> "$QA/logs/perf-run.log"
