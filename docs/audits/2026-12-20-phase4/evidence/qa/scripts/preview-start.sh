#!/usr/bin/env bash
# Serve the verified e2e build from the candidate worktree on 127.0.0.1:4173.
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
WT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree
cd "$WT/web"
nohup npx vite preview --outDir dist-e2e --port 4173 --strictPort --host 127.0.0.1 > "$QA/logs/preview-4173.log" 2>&1 &
echo $! > "$QA/preview-4173.pid"
for i in $(seq 1 30); do curl -sS -m 2 -o /dev/null http://127.0.0.1:4173/ 2>/dev/null && break; sleep 0.5; done
head -4 "$QA/logs/preview-4173.log"
