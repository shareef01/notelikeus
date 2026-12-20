#!/usr/bin/env bash
# Phase 1 rehearsal on migrated DB (47 migrations) with the new Worker.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
LOG=$ROOT/logs/phase1
mkdir -p "$LOG"
DB_CONTAINER=supabase_db_notelikeus-p4bt

run() {
  local name="$1"; shift
  echo "=== $name"
  ( set -a; . "$ROOT/stack.env"; set +a; "$@" ) > "$LOG/$name.log" 2>&1
  local code=$?
  echo "$name EXIT=$code"
  tail -n 4 "$LOG/$name.log"
  echo
}

start_migrated() {
  echo "=== db reset (47 migrations)"
  supabase db reset --workdir "$ROOT/workdir" --yes > "$LOG/db-reset.log" 2>&1
  echo "db-reset EXIT=$?"
  tail -n 3 "$LOG/db-reset.log"
  PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -Atc "select 'migrations=' || count(*) from supabase_migrations.schema_migrations; select 'queue=' || count(*) from public.account_deletion_requests;"
  echo
}

ensure_new_worker() {
  "$ROOT/scripts/worker_ctl.sh" start new > "$LOG/worker-start-new.log" 2>&1 || { echo "Worker start failed"; cat "$LOG/worker-start-new.log"; exit 1; }
}

case "${1:-all}" in
  reset) start_migrated; exit 0 ;;
  rest) ;;
  all) start_migrated ;;
esac

ensure_new_worker

run worker-http-matrix node "$ROOT/scripts/worker_http_matrix.mjs"
run worker-key-failclosed node "$ROOT/scripts/worker_key_failclosed.mjs"
run db02-abuse env QA_ENV_FILE="$ROOT/stack.env" DB_CONTAINER="$DB_CONTAINER" WORKER_URL=http://127.0.0.1:8787 bash "$ROOT/scripts/db02-abuse-p4bt.sh"
run db01-db02-race env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$ROOT/scripts/db01-db02-final-race-p4bt.sh"
run race-attachment env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-attachment-control-note-lock env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" ATTACHMENT_RACE_CONTROL=note-lock bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-attachment-control-finalize-locks env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" ATTACHMENT_RACE_CONTROL=finalize-locks bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-note-write env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/note-write-race.test.sh"
run race-wipe-lock env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/wipe-lock-race.test.sh"
run lifecycle-e2e node "$ROOT/scripts/lifecycle.e2e.p4bt.mjs"

# Account deletion E2E needs the Worker's /__scheduled endpoint.
echo "=== restart Worker with --test-scheduled for account-deletion E2E"
"$ROOT/scripts/worker_ctl.sh" start new-scheduled > "$LOG/worker-start-scheduled.log" 2>&1
echo "worker-scheduled EXIT=$?"
run account-deletion-e2e env PATH="/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin:$PATH" \
  API_URL="$(grep '^API_URL=' "$ROOT/stack.env" | cut -d= -f2-)" \
  ANON_KEY="$(grep '^ANON_KEY=' "$ROOT/stack.env" | cut -d= -f2-)" \
  SERVICE_ROLE_KEY="$(grep '^SERVICE_ROLE_KEY=' "$ROOT/stack.env" | cut -d= -f2-)" \
  WORKER_URL=http://127.0.0.1:8787 R2_BUCKET=notelikeus-attachments-dev \
  node "$ROOT/scripts/account-deletion-e2e.p4bt.mjs"

echo "=== DB state after E2E (leftover synthetic rows before final pgTAP)"
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -Atc "select 'users=' || count(*) from auth.users; select 'queue=' || count(*) from public.account_deletion_requests; select owner_id || '|' || requested_at || '|' || coalesce(auth_user_deleted_at::text,'NULL') from public.account_deletion_requests order by requested_at;"
run pgtap-after-e2e supabase test db --workdir "$ROOT/workdir"
echo "PHASE1 DONE"
