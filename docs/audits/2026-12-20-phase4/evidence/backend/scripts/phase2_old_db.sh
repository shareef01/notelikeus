#!/usr/bin/env bash
# Phase 2: genuine old DB (45 migrations) -> old/new Worker compatibility -> Worker-first migration.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
LOG=$ROOT/logs/phase2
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

echo "=== old DB state"
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -Atc \
  "select 'migrations=' || count(*) || ' max=' || max(version) from supabase_migrations.schema_migrations;
   select 'worker_rpc=' || count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';
   select 'old7_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE') || ' old7_svc=' || has_function_privilege('service_role','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE') || ' old7_anon=' || has_function_privilege('anon','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE');
   select 'queue=' || count(*) from public.account_deletion_requests;" | tee "$ROOT/evidence/old-db-state.txt"
echo

# (a) old Worker + old DB baseline
run worker-start-old "$ROOT/scripts/worker_ctl.sh" start old
run smoke-old-worker-old-db env EXPECT=full WORKER_URL=http://127.0.0.1:8787 SMOKE_LABEL=old-worker-old-db node "$ROOT/scripts/worker_smoke.mjs"

# (b) new Worker + old DB: fallback only because trusted RPC is missing
run worker-start-new "$ROOT/scripts/worker_ctl.sh" start new
run smoke-new-worker-old-db env EXPECT=full WORKER_URL=http://127.0.0.1:8787 SMOKE_LABEL=new-worker-old-db node "$ROOT/scripts/worker_smoke.mjs"
echo "--- fallback warning in Worker log (new Worker on old DB)"
grep -n "Trusted attachment finalization RPC unavailable" "$ROOT/logs/worker-new.log" || echo "NO FALLBACK WARNING FOUND"
echo

# (c) Worker-first allowlist guard against the real pending state
run guard-both bash "$ROOT/scripts/guard_rehearsal.sh" both "$ROOT/evidence/guard-rehearsal-both.log"
run guard-all-synthetic bash "$ROOT/scripts/guard_rehearsal.sh" all "$ROOT/evidence/guard-rehearsal-all-synthetic.log"

# (d) Worker-first: apply the pending migrations while the new Worker is live
echo "=== apply pending migrations with supabase migration up (Worker stays up)"
supabase migration up --workdir "$ROOT/workdir" > "$LOG/migration-up.log" 2>&1
echo "migration-up EXIT=$?"
tail -n 6 "$LOG/migration-up.log"
PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -Atc \
  "select 'migrations=' || count(*) || ' max=' || max(version) from supabase_migrations.schema_migrations;
   select 'worker_rpc=' || count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';
   select 'worker_rpc_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)','EXECUTE') || ' old7_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE');" \
  | tee "$ROOT/evidence/after-migration-up-state.txt"
echo

# (e) new Worker + migrated DB after Worker-first: trusted path must now be used
run smoke-new-worker-after-migration env EXPECT=full WORKER_URL=http://127.0.0.1:8787 SMOKE_LABEL=new-worker-after-worker-first node "$ROOT/scripts/worker_smoke.mjs"
run db02-abuse-after-migration env QA_ENV_FILE="$ROOT/stack.env" DB_CONTAINER="$DB_CONTAINER" WORKER_URL=http://127.0.0.1:8787 bash "$ROOT/scripts/db02-abuse-p4bt.sh"
run pgtap-after-migration-up supabase test db --workdir "$ROOT/workdir"
echo "PHASE2 OLD-DB DONE"
