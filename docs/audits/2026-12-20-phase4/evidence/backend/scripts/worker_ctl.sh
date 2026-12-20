#!/usr/bin/env bash
# Start/stop local Workers for the p4bt compatibility matrix on port 8787.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
WRANGLER=/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler
PORT=8787
PIDFILE=$ROOT/worker.pid

port_pid() { ss -ltnp 2>/dev/null | awk -v p=":$PORT" '$4 ~ p { match($0, /pid=[0-9]+/); if (RSTART) print substr($0, RSTART+4, RLENGTH-4) }' | head -1; }
stop_worker() {
  if [[ -f "$PIDFILE" ]]; then
    local pid; pid="$(cat "$PIDFILE")"
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    rm -f "$PIDFILE"
  fi
  for _ in $(seq 1 20); do
    [[ -z "$(port_pid)" ]] && break
    sleep 0.25
  done
  local p; p="$(port_pid)"
  if [[ -n "$p" ]]; then kill -TERM "$p" 2>/dev/null || true; sleep 1; fi
  p="$(port_pid)"
  if [[ -n "$p" ]]; then kill -KILL "$p" 2>/dev/null || true; sleep 0.5; fi
}
wait_ready() {
  for _ in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:$PORT/v1/account" 2>/dev/null || true)"
    [[ "$code" == "405" ]] && { echo "worker ready on $PORT (HTTP 405 health)"; return 0; }
    sleep 0.5
  done
  echo "worker did not become ready on $PORT"; return 1
}
start_worker() {
  local variant="$1" dir log extra="${2:-}"
  case "$variant" in
    new) dir="$ROOT/worker"; log="$ROOT/logs/worker-new.log" ;;
    old) dir="$ROOT/old-worker-extract/workers/attachments"; log="$ROOT/logs/worker-old.log" ;;
    new-scheduled) dir="$ROOT/worker"; log="$ROOT/logs/worker-new-scheduled.log"; extra="--test-scheduled" ;;
    *) echo "unknown variant $variant"; return 2 ;;
  esac
  stop_worker
  : > "$log"
  ( cd "$dir" && exec setsid env WRANGLER_SEND_METRICS=false CI=1 "$WRANGLER" dev --port "$PORT" --ip 127.0.0.1 $extra >> "$log" 2>&1 ) &
  echo $! > "$PIDFILE"
  wait_ready || { tail -20 "$log"; return 1; }
  echo "started $variant (pid $(cat "$PIDFILE"), log $log)"
}
case "${1:-}" in
  stop) stop_worker; echo "stopped";;
  status) echo "port_pid=$(port_pid) pidfile=$(cat "$PIDFILE" 2>/dev/null || echo none)"; tail -3 "$ROOT/logs/worker-new.log" 2>/dev/null | tail -1;;
  start) start_worker "${2:-new}" "${3:-}";;
  *) echo "usage: $0 stop|status|start new|old|new-scheduled"; exit 2;;
esac
