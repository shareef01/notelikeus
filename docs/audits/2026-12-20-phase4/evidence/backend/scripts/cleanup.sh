#!/usr/bin/env bash
# Teardown p4bt stack/volumes/Workers and record verification. Never touches owner DB/containers.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
LOG=$ROOT/logs
OUT=$ROOT/evidence/cleanup-verification.txt
echo '=== stopping local Workers ==='
bash "$ROOT/scripts/worker_ctl.sh" stop || true
pkill -f 'wrangler dev --port 8787' 2>/dev/null || true
pkill -f 'worker-nokey|worker-wrongkey' 2>/dev/null || true
sleep 2
echo '=== supabase stop ==='
supabase stop --workdir "$ROOT/workdir" --no-backup --yes > "$LOG/cleanup-supabase-stop.log" 2>&1; echo "supabase-stop EXIT=$?"; tail -3 "$LOG/cleanup-supabase-stop.log"
sleep 2
echo '=== removing disposable secrets/keys from archive ==='
rm -f "$ROOT/stack.env" "$ROOT/status.json" "$ROOT"/worker/.dev.vars "$ROOT"/old-worker-extract/workers/attachments/.dev.vars "$ROOT"/worker-*.dev.vars
rm -rf "$ROOT/worker-nokey" "$ROOT/worker-wrongkey"
{
  echo "=== p4bt cleanup verification $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo '--- p4bt containers (expect none) ---'
  docker ps -a --format '{{.Names}}\t{{.Status}}' | grep 'notelikeus-p4bt' || echo 'none'
  echo '--- p4bt volumes (expect none) ---'
  docker volume ls --format '{{.Name}}' | grep 'notelikeus-p4bt' || echo 'none'
  echo '--- p4bt networks (expect none) ---'
  docker network ls --format '{{.Name}}' | grep 'notelikeus-p4bt' || echo 'none'
  echo '--- listening ports 5832x/5833x/8787-8791 (expect none) ---'
  ss -ltn 2>/dev/null | grep -E ':(58320|58324|58325|58326|58327|58328|58329|58330|8787|8790|8791)\b' || echo 'none'
  echo '--- owner DB container state (must be untouched/stopped) ---'
  docker ps -a --format '{{.Names}}\t{{.Status}}' | grep 'supabase_db_notelikeus\b' || echo 'owner DB container not listed'
  echo '--- owner DB port 54325 listener (expect none) ---'
  ss -ltn 2>/dev/null | grep -E ':54325\b' || echo 'none'
  echo '--- wrangler/workerd processes for p4bt (expect none) ---'
  pgrep -af 'wrangler dev --port 8787|worker-nokey|worker-wrongkey' | grep -v pgrep || echo 'none'
  echo '--- remaining p4bt archive dirs ---'
  ls -d "$ROOT"/* 2>/dev/null
  echo '--- secrets removed? (expect missing) ---'
  for f in "$ROOT/stack.env" "$ROOT/status.json" "$ROOT/worker/.dev.vars" "$ROOT/old-worker-extract/workers/attachments/.dev.vars"; do [[ -e "$f" ]] && echo "STILL PRESENT $f" || echo "removed $f"; done
} | tee "$OUT"
