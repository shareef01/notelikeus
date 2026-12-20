#!/usr/bin/env bash
# Phase 4 perf: N alternating pairs of baseline 0ad1445e vs final Phase 4 web candidate.
# Both bundles are `vite build --mode e2e` builds of committed trees, served by the same static
# server on loopback (baseline :4181, final :4180), guest mode, same perf-p4.mjs probe.
# Run order alternates within pairs: odd pair = baseline->final, even pair = final->baseline.
# Usage: run-pairs.sh <rounds> [baseline_dir] [final_dir]
set -uo pipefail
ROUNDS="${1:-5}"
BULK=/mnt/dev-data/archive/notelikeus-p4perf
BASE_DIR="${2:-$BULK/baseline-dist}"
FINAL_DIR="${3:-$BULK/final-dist}"
PERF=/tmp/notelikeus-phase4-perf
PERF_DIR="$PERF/perf"
LOG="$PERF/logs/perf-run.log"
SCRIPTS="$PERF/scripts"
BASE_LABEL="${BASE_LABEL:-baseline-0ad1445e}"
FINAL_LABEL="${FINAL_LABEL:-final-p4}"
mkdir -p "$PERF_DIR" "$PERF/logs" "$BULK/serve-baseline" "$BULK/serve-final"
: > "$LOG"
BASE_INDEX=$(sha256sum "$BASE_DIR/index.html" | cut -d' ' -f1)
BASE_SW=$(sha256sum "$BASE_DIR/sw.js" | cut -d' ' -f1)
FINAL_INDEX=$(sha256sum "$FINAL_DIR/index.html" | cut -d' ' -f1)
FINAL_SW=$(sha256sum "$FINAL_DIR/sw.js" | cut -d' ' -f1)
{
  echo "=== perf run started $(date -Is) rounds=$ROUNDS ==="
  echo "baseline index sha256=$BASE_INDEX sw=$BASE_SW dir=$BASE_DIR"
  echo "final    index sha256=$FINAL_INDEX sw=$FINAL_SW dir=$FINAL_DIR"
  echo "host: $(uname -srm), $(nproc) logical cores, loadavg before=$(cut -d' ' -f1-3 /proc/loadavg)"
} | tee -a "$LOG"
ln -sfn "$BASE_DIR" "$BULK/serve-baseline/current"
ln -sfn "$FINAL_DIR" "$BULK/serve-final/current"
cd "$SCRIPTS"
node static-server.mjs 4181 "$BULK/serve-baseline" > "$PERF/logs/perf-static-baseline.log" 2>&1 &
BASE_PID=$!
node static-server.mjs 4180 "$BULK/serve-final" > "$PERF/logs/perf-static-final.log" 2>&1 &
FINAL_PID=$!
trap 'kill $BASE_PID $FINAL_PID 2>/dev/null || true' EXIT
sleep 1
got_b=$(curl -sS -m 5 http://127.0.0.1:4181/ | sha256sum | cut -d' ' -f1)
got_f=$(curl -sS -m 5 http://127.0.0.1:4180/ | sha256sum | cut -d' ' -f1)
got_bsw=$(curl -sS -m 5 http://127.0.0.1:4181/sw.js | sha256sum | cut -d' ' -f1)
got_fsw=$(curl -sS -m 5 http://127.0.0.1:4180/sw.js | sha256sum | cut -d' ' -f1)
echo "served baseline index=$got_b sw=$got_bsw" | tee -a "$LOG"
echo "served final    index=$got_f sw=$got_fsw" | tee -a "$LOG"
if [ "$got_b" != "$BASE_INDEX" ] || [ "$got_f" != "$FINAL_INDEX" ] || [ "$got_bsw" != "$BASE_SW" ] || [ "$got_fsw" != "$FINAL_SW" ]; then
  echo "FAIL: served hash mismatch" | tee -a "$LOG"; exit 1
fi
run_one() {
  local label="$1" url="$2" out="$3"
  local before after
  before="$(cut -d' ' -f1-3 /proc/loadavg)"
  PERF_URL="$url" PERF_LABEL="$label" PERF_OUT="$out" node perf-p4.mjs >> "$LOG" 2>&1
  local rc=$?
  after="$(cut -d' ' -f1-3 /proc/loadavg)"
  echo "run $label exit=$rc loadavg_before=$before loadavg_after=$after at=$(date -Is)" | tee -a "$LOG"
  return $rc
}
FAILS=0
for round in $(seq 1 "$ROUNDS"); do
  echo "--- pair $round (order: $([ $((round % 2)) -eq 1 ] && echo baseline-first || echo final-first)) loadavg=$(cut -d' ' -f1-3 /proc/loadavg) ---" | tee -a "$LOG"
  if [ $((round % 2)) -eq 1 ]; then
    run_one "${BASE_LABEL}-r${round}" http://127.0.0.1:4181 "$PERF_DIR/perf-${BASE_LABEL}-r${round}.json" || FAILS=$((FAILS+1))
    run_one "${FINAL_LABEL}-r${round}" http://127.0.0.1:4180 "$PERF_DIR/perf-${FINAL_LABEL}-r${round}.json" || FAILS=$((FAILS+1))
  else
    run_one "${FINAL_LABEL}-r${round}" http://127.0.0.1:4180 "$PERF_DIR/perf-${FINAL_LABEL}-r${round}.json" || FAILS=$((FAILS+1))
    run_one "${BASE_LABEL}-r${round}" http://127.0.0.1:4181 "$PERF_DIR/perf-${BASE_LABEL}-r${round}.json" || FAILS=$((FAILS+1))
  fi
done
echo "PERF_DONE $(date -Is) rounds=$ROUNDS fails=$FAILS loadavg=$(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$LOG"
exit $FAILS
