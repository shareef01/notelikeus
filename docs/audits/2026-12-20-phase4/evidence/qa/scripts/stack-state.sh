#!/usr/bin/env bash
# Snapshot the p4qa stack identity/config/migrations/Worker state for evidence.
set -uo pipefail
QA=/tmp/notelikeus-phase4-qa
WD=/mnt/dev-data/archive/notelikeus-p4qa/workdir
OUT="${1:-$QA/evidence/stack-state.txt}"
{
  echo "=== p4qa stack state $(date -Is) ==="
  echo "--- candidate worktree ---"
  git -C /mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree rev-parse HEAD 2>/dev/null || true
  echo "--- containers (p4qa) ---"
  docker ps --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}' | grep p4qa | sort
  echo "--- volumes ---"
  docker volume ls --format '{{.Name}}' | grep -E 'p4qa' | sort
  echo "--- db identity ---"
  docker exec supabase_db_notelikeus-p4qa psql -U postgres -d postgres -qtA -c \
    "select 'db='||current_database()||' server='||current_setting('server_version')||' migrations='||(select count(*) from supabase_migrations.schema_migrations)||' public_tables='||(select count(*) from pg_tables where schemaname='public');"
  echo "--- latest migrations ---"
  docker exec supabase_db_notelikeus-p4qa psql -U postgres -d postgres -qtA -c \
    "select version from supabase_migrations.schema_migrations order by version desc limit 6;"
  echo "--- worker ---"
  curl -sS -m 10 -o /dev/null -w 'worker GET /v1/account -> %{http_code}\n' http://127.0.0.1:8796/v1/account || true
  cat /mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree/workers/attachments/wrangler.toml 2>/dev/null | grep -E '^SUPABASE_URL|^name|^crons' || true
  echo "--- config hashes ---"
  sha256sum "$WD/supabase/config.toml" /tmp/notelikeus-phase4-qa/qa-supabase.env 2>/dev/null || true
} | tee "$OUT"
