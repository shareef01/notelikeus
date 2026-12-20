#!/usr/bin/env bash
# Snapshot the p3qa stack identity/config/migrations/Worker state for evidence.
set -uo pipefail
QA=/tmp/notelikeus-phase3-qa
WD=/mnt/dev-data/archive/notelikeus-p3qa/workdir
OUT="${1:-$QA/evidence/stack-state.txt}"
{
  echo "=== p3qa stack state $(date -Is) ==="
  echo "--- candidate worktree ---"
  git -C /mnt/dev-data/archive/notelikeus-p3qa/candidate-worktree rev-parse HEAD 2>/dev/null || true
  echo "--- containers (p3qa) ---"
  docker ps --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}' | grep p3qa | sort
  echo "--- volumes ---"
  docker volume ls --format '{{.Name}}' | grep -E 'p3qa' | sort
  echo "--- db identity ---"
  docker exec supabase_db_notelikeus-p3qa psql -U postgres -d postgres -qtA -c \
    "select 'db='||current_database()||' server='||current_setting('server_version')||' migrations='||(select count(*) from supabase_migrations.schema_migrations)||' public_tables='||(select count(*) from pg_tables where schemaname='public');"
  echo "--- latest migrations ---"
  docker exec supabase_db_notelikeus-p3qa psql -U postgres -d postgres -qtA -c \
    "select version from supabase_migrations.schema_migrations order by version desc limit 6;"
  echo "--- worker ---"
  curl -sS -m 10 -o /dev/null -w 'worker GET /v1/account -> %{http_code}\n' http://127.0.0.1:8788/v1/account || true
  cat /mnt/dev-data/archive/notelikeus-p3qa/candidate-worktree/workers/attachments/wrangler.toml 2>/dev/null | grep -E '^SUPABASE_URL|^name|^crons' || true
  echo "--- config hashes ---"
  sha256sum "$WD/supabase/config.toml" /tmp/notelikeus-phase3-qa/qa-supabase.env 2>/dev/null || true
} | tee "$OUT"
