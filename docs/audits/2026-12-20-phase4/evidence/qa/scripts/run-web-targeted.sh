#!/usr/bin/env bash
# Targeted web runtime lanes on the committed candidate e2e build (preview 4173), p4qa stack,
# Worker 8796. Each subcommand writes its own log + evidence. No product edits; local synthetic
# accounts only. Never run concurrently with the Android emulator.
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
BULK=/mnt/dev-data/archive/notelikeus-p4qa
WWT="$BULK/candidate-worktree"
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
E="$QA/evidence"
ANON="$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | head -1 | cut -d= -f2- | tr -d '"')"
API="http://127.0.0.1:62326"
WORKER="http://127.0.0.1:8796"
export FLOW_ENV_FILE="$QA/qa-supabase.env"
export VITE_ATTACHMENTS_WORKER_URL="$WORKER"
export PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4qa/browsers
export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
export P4_EDGE_BIN="${P4_EDGE_BIN:-/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge}"
export P4_REPO_DIR="$REPO"
export P4_BASE_URL=http://127.0.0.1:4173
BROWSER_CFG="$REPO/docs/audits/2026-12-20-phase4/evidence/web/scripts/pw-p4-browsers.config.cjs"
mkdir -p "$E" "$QA/logs"

ensure_static() {
  if ! curl -sS -m 2 -o /dev/null http://127.0.0.1:4280/ 2>/dev/null; then
    mkdir -p "$BULK/serve-final"
    ln -sfn "$WWT/web/dist-e2e" "$BULK/serve-final/current"
    nohup node "$QA/scripts/qa2-static-server.mjs" 4280 "$BULK/serve-final" > "$QA/logs/static-4280.log" 2>&1 &
    echo $! > "$QA/static-4280.pid"
    for i in $(seq 1 20); do curl -sS -m 2 -o /dev/null http://127.0.0.1:4280/ 2>/dev/null && break; sleep 0.5; done
  fi
}

ensure_devserver() {
  if ! curl -sS -m 2 -o /dev/null http://127.0.0.1:4174/ 2>/dev/null; then
    ( cd "$REPO/web" && VITE_E2E=1 VITE_SUPABASE_URL="$API" VITE_SUPABASE_ANON_KEY="$ANON" VITE_ATTACHMENTS_WORKER_URL="$WORKER" \
        nohup npx vite --mode e2e --host 127.0.0.1 --port 4174 > "$QA/logs/devserver-4174.log" 2>&1 & echo $! > "$QA/devserver-4174.pid" )
    for i in $(seq 1 40); do curl -sS -m 2 -o /dev/null http://127.0.0.1:4174/ 2>/dev/null && break; sleep 0.5; done
  fi
}

case "${1:-}" in
  f11)
    FLOW_URL=http://127.0.0.1:4173 FLOW_EVIDENCE="$E/f11-cleanup" node "$QA/scripts/qa3-f11-cleanup.mjs" > "$QA/logs/f11-cleanup.log" 2>&1
    echo "f11 exit=$?"; tail -3 "$QA/logs/f11-cleanup.log"
    ;;
  probe)
    FLOW_URL=http://127.0.0.1:4173 node "$QA/scripts/probe-ab-reload.mjs" > "$E/probe-ab-reload.log" 2>&1
    echo "probe-ab exit=$?"; cat "$E/probe-ab-reload.log"
    ;;
  auth)
    ensure_static
    FLOW_URL=http://127.0.0.1:4280 FLOW_EVIDENCE="$E/auth-flows" node "$QA/scripts/qa2-auth-flows.mjs" > "$QA/logs/auth-flows.log" 2>&1
    echo "auth-flows exit=$?"; grep -E 'PASS|FAIL|checks|passed|failed' "$QA/logs/auth-flows.log" | tail -5
    ;;
  axe)
    for p in firefox mobile-firefox; do
      npx playwright test --config "$BROWSER_CFG" --project="$p" e2e/accessibility.spec.ts --output "$BULK/test-results-axe/$p" > "$QA/logs/axe-ff-$p.log" 2>&1
      echo "axe $p exit=$? $(grep -E 'passed|failed|skipped' "$QA/logs/axe-ff-$p.log" | tail -1)"
    done
    ;;
  axe-userspace)
    for p in webkit mobile-safari edge mobile-edge; do
      npx playwright test --config "$BROWSER_CFG" --project="$p" e2e/accessibility.spec.ts --output "$BULK/test-results-axe/$p" > "$QA/logs/axe-us-$p.log" 2>&1
      echo "axe $p exit=$? $(grep -E 'passed|failed|skipped' "$QA/logs/axe-us-$p.log" | tail -1)"
    done
    ;;
  sw)
    if ! curl -sS -m 2 -o /dev/null http://127.0.0.1:4286/ 2>/dev/null; then
      mkdir -p "$BULK/sw-builds"
      nohup node "$QA/scripts/qa2-static-server.mjs" 4286 "$BULK/sw-builds" > "$QA/logs/static-4286.log" 2>&1 &
      echo $! > "$QA/static-4286.pid"
      for i in $(seq 1 20); do curl -sS -m 2 -o /dev/null http://127.0.0.1:4286/ 2>/dev/null && break; sleep 0.5; done
    fi
    SW_PORT=4286 SW_ROOT="$BULK/sw-builds" SW_EVIDENCE="$E/sw-update" node "$QA/scripts/sw-update-test.mjs" > "$QA/logs/sw-update.log" 2>&1
    echo "sw exit=$?"; tail -4 "$QA/logs/sw-update.log"
    ;;
  multitab)
    ensure_static
    MT_URL=http://127.0.0.1:4280 MT_EVIDENCE="$E/multitab" node "$QA/scripts/qa2-multitab.mjs" > "$QA/logs/multitab.log" 2>&1
    echo "multitab exit=$?"; tail -4 "$QA/logs/multitab.log"
    ;;
  surfaces)
    ensure_devserver
    npx playwright test --config "$QA/qa-config/pw-surfaces-q.cjs" --output "$BULK/test-results-surfaces" > "$QA/logs/surfaces.log" 2>&1
    echo "surfaces exit=$?"; grep -E 'passed|failed|skipped' "$QA/logs/surfaces.log" | tail -4
    ;;
  *)
    echo "usage: $0 [f11|probe|auth|axe|axe-userspace|sw|multitab|surfaces]"; exit 2;;
esac
