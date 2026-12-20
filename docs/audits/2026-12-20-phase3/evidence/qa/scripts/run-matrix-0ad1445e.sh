#!/usr/bin/env bash
# Independent final matrix on 0ad1445e, preview 4173 (served hash 24fb8a25...), p3qa stack + Worker 8788.
set -uo pipefail
WWT=/mnt/dev-data/archive/notelikeus-p3qa/web-worktree/web
QA=/tmp/notelikeus-phase3-qa
OUT=/mnt/dev-data/archive/notelikeus-p3qa/test-results-final-0ad1445e
mkdir -p "$OUT"
cd "$WWT"
export VITE_ATTACHMENTS_WORKER_URL=http://127.0.0.1:8788
for p in chromium mobile-chrome firefox mobile-firefox; do
  ( npx playwright test --project="$p" --output "$OUT/$p" > "$QA/logs/matrix-0ad1445e-$p.log" 2>&1; echo "PROJECT $p exit=$?" >> "$QA/logs/matrix-0ad1445e-$p.log" ) &
done
wait
echo "MATRIX_DONE $(date -Is)"
for p in chromium mobile-chrome firefox mobile-firefox; do
  echo "== $p =="; grep -E "passed|failed|skipped|flaky|PROJECT" "$QA/logs/matrix-0ad1445e-$p.log" | tail -5
done
