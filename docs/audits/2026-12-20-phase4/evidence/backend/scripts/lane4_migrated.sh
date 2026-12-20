#!/usr/bin/env bash
# Lane 4: new Worker + migrated DB (47) full regression batch on p4bt.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
LOG=$ROOT/logs
DB_CONTAINER=supabase_db_notelikeus-p4bt
WRANGLER_BIN=/home/shareef01/.npm/_npx/32026684e21afda6/node_modules/.bin
run() {
  local name="$1"; shift
  echo "=== $name"
  ( set -a; . "$ROOT/stack.env"; set +a; "$@" ) > "$LOG/lane4-$name.log" 2>&1
  local code=$?
  echo "$name EXIT=$code"
  tail -n 3 "$LOG/lane4-$name.log"
  echo
}
run http-matrix node "$ROOT/scripts/worker_http_matrix.mjs"
run key-failclosed node "$ROOT/scripts/worker_key_failclosed.mjs"
run db02-abuse env QA_ENV_FILE="$ROOT/stack.env" DB_CONTAINER="$DB_CONTAINER" WORKER_URL=http://127.0.0.1:8787 bash "$ROOT/scripts/db02-abuse-p4bt.sh"
run db01-db02-race env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" DB01_CONTROL=1 bash "$ROOT/scripts/db01-db02-final-race-p4bt.sh"
run race-attachment env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-control-note-lock env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" ATTACHMENT_RACE_CONTROL=note-lock bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-control-finalize-locks env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" ATTACHMENT_RACE_CONTROL=finalize-locks bash "$REPO/scripts/ops/attachment-finalize-delete-race.test.sh"
run race-note-write env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/note-write-race.test.sh"
run race-wipe-lock env NOTELIKEUS_DB_CONTAINER="$DB_CONTAINER" bash "$REPO/scripts/ops/wipe-lock-race.test.sh"
run lifecycle-e2e env PATH="$WRANGLER_BIN:$PATH" node "$ROOT/scripts/lifecycle.e2e.p4bt.mjs"
echo '=== DB probes'
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -f "$ROOT/scripts/db_trust_probe.sql" > "$LOG/lane4-db-trust-probe.log" 2>&1; echo "db-trust-probe EXIT=$?"; grep -c '^ok\|PASS\|FAIL' "$LOG/lane4-db-trust-probe.log" || true
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -f "$ROOT/scripts/acl_audit.sql" > "$LOG/lane4-acl-audit.log" 2>&1; echo "acl-audit EXIT=$?"
run acl-role-probe bash "$ROOT/scripts/db_acl_role_probe.sh"
run db04-boundary-probe bash -c "PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -f $ROOT/scripts/db04_boundary_probe.sql"
run pgtap-clean supabase test db --workdir "$ROOT/workdir"
echo '=== restarting Worker with --test-scheduled for account-deletion E2E'
"$ROOT/scripts/worker_ctl.sh" start new-scheduled > "$LOG/lane4-worker-start-scheduled.log" 2>&1; echo "worker-scheduled EXIT=$?"
run account-deletion-e2e env PATH="$WRANGLER_BIN:$PATH" R2_BUCKET=notelikeus-attachments-dev node "$ROOT/scripts/account-deletion-e2e.p4bt.mjs"
echo '=== DB state after E2E'
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -Atc "select 'users=' || count(*) from auth.users; select 'queue=' || count(*) from public.account_deletion_requests; select 'migrations=' || count(*) from supabase_migrations.schema_migrations;"
echo "LANE4 DONE"
