#!/usr/bin/env bash
# Run the rolled-back DB EXPLAIN benchmark against a disposable (non-owner) stack DB.
# Safety: single transaction ending in ROLLBACK; throwaway bench users; no committed rows.
# Usage: run-db-bench.sh [DB_URL]
set -uo pipefail
ENV_FILE=/mnt/dev-data/archive/notelikeus-p4bt/stack.env
DB_URL="${1:-$(grep -E '^DB_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)}"
HOST_PORT="$(printf '%s' "$DB_URL" | sed -E 's#.*@([^/]+)/.*#\1#')"
# Refuse anything that is not the disposable p4bt loopback stack (owner DB is 54325; p4bt is 58325).
case "$HOST_PORT" in
  127.0.0.1:58325|localhost:58325) ;;
  *) echo "REFUSE: DB_URL host $HOST_PORT is not the disposable p4bt stack (127.0.0.1:58325)"; exit 1 ;;
esac
PERF=/tmp/notelikeus-phase4-perf
echo "=== DB EXPLAIN bench $(date -Is) target=$HOST_PORT ===" | tee "$PERF/perf/db-explain.log"
psql "$DB_URL" -v ON_ERROR_STOP=1 -X -f "$PERF/scripts/db-bench.sql" >> "$PERF/perf/db-explain.log" 2>&1
rc=$?
echo "psql_exit=$rc" | tee -a "$PERF/perf/db-explain.log"
echo "=== finished $(date -Is) ===" | tee -a "$PERF/perf/db-explain.log"
exit $rc
