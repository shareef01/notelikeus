#!/usr/bin/env bash
# Independent final matrix on 0ad1445e, preview 4173 (served hash 24fb8a25...), p4qa stack + Worker 8796.
set -uo pipefail
WWT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree/web
QA=/tmp/notelikeus-phase4-qa
OUT=/mnt/dev-data/archive/notelikeus-p4qa/test-results-final-0ad1445e
mkdir -p "$OUT"
cd "$WWT"
export VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8796
for p in chromium mobile-chrome firefox mobile-firefox; do
  ( npx playwright test --project="$p" --output "$OUT/$p" > "$QA/logs/matrix-0ad1445e-$p.log" 2>&1; echo "PROJECT $p exit=$?" >> "$QA/logs/matrix-0ad1445e-$p.log" ) &
done
wait
echo "MATRIX_DONE $(date -Is)"
for p in chromium mobile-chrome firefox mobile-firefox; do
  echo "== $p =="; grep -E "passed|failed|skipped|flaky|PROJECT" "$QA/logs/matrix-0ad1445e-$p.log" | tail -5
done
