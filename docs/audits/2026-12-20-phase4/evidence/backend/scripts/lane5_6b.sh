#!/usr/bin/env bash
# Corrected rerun of the smoke/reversal portions of lane 5/6 (first lane5_6.sh attempt had an
# env-prefix harness bug: `EXPECT=...` was treated as a command). The DB migration-state steps in
# the first attempt (reversal apply/verify, reopened-trust demo) were valid; this reruns on the
# clean recovered stack.
set -uo pipefail
ROOT=/mnt/dev-data/archive/notelikeus-p4bt
LOG=$ROOT/logs
export PGPASSWORD=postgres
PSQL=(psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X)
run_env() { ( set -a; . "$ROOT/stack.env"; set +a; env "$@" ); }

echo '=== LANE 5 (rerun): legacy old Worker (4f4b2e6f) on migrated DB (47) ==='
"$ROOT/scripts/worker_ctl.sh" start old > "$LOG/lane5-worker-start-old.log" 2>&1; echo "start-old EXIT=$?"
sleep 1
run_env EXPECT=denied SMOKE_LABEL=old-worker-migrated-db R2_CHECK_DIR="$ROOT/old-worker-extract/workers/attachments" \
  node "$ROOT/scripts/worker_smoke.mjs" > "$LOG/lane5-old-worker-migrated-smoke.log" 2>&1
echo "old-worker-migrated-smoke EXIT=$?"; cat "$LOG/lane5-old-worker-migrated-smoke.log"
cp "$LOG/worker-old.log" "$LOG/lane5-old-worker-migrated.log"
echo '--- old Worker log tail ---'; tail -8 "$LOG/lane5-old-worker-migrated.log"
echo '--- DB rows after refusal (expect 0 live, 0 all) ---'
"${PSQL[@]}" -Atc "select 'live_rows=' || count(*) from public.note_attachments where deleted_at is null; select 'all_rows=' || count(*) from public.note_attachments; select 'queue=' || count(*) from public.account_deletion_requests;" | tee "$LOG/lane5-db-state.txt"

echo; echo '=== LANE 6 (rerun): reversal -> new Worker fallback -> old Worker rollback ==='
"${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$ROOT/scripts/reversal_DB02_temporary.sql" > "$LOG/lane6-reversal-apply.log" 2>&1; echo "reversal-apply EXIT=$?"; tail -2 "$LOG/lane6-reversal-apply.log"
"${PSQL[@]}" -f "$ROOT/scripts/reversal_verify.sql" > "$LOG/probes-reversal-verify.txt" 2>&1; echo "reversal-verify EXIT=$?"; grep -E 'worker_rpc_count|core_count|finalize|auth_exec|^ +[0-9]+' "$LOG/probes-reversal-verify.txt" | head -14
"${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$ROOT/scripts/reopened_trust_demo.sql" > "$LOG/probes-reopened-trust-after-reversal.txt" 2>&1; echo "reopened-trust EXIT=$?"; grep -E 'att-legacy|size_bytes|7-arg|6-arg' "$LOG/probes-reopened-trust-after-reversal.txt" | head -8
"${PSQL[@]}" -Atc "select 'migrations=' || count(*) || ' max=' || max(version) from supabase_migrations.schema_migrations;" | tee -a "$LOG/lane6-reversal-apply.log"

echo '--- new Worker on reversed DB (fallback expected) ---'
"$ROOT/scripts/worker_ctl.sh" start new > "$LOG/lane6-worker-start-new-reversed.log" 2>&1; echo "start-new EXIT=$?"
sleep 1
run_env EXPECT=full SMOKE_LABEL=new-worker-reversed-db R2_CHECK_DIR="$ROOT/worker" \
  node "$ROOT/scripts/worker_smoke.mjs" > "$LOG/lane6-new-worker-reversed-smoke.log" 2>&1
echo "new-worker-reversed EXIT=$?"; cat "$LOG/lane6-new-worker-reversed-smoke.log"
cp "$LOG/worker-new.log" "$LOG/lane6-new-worker-reversed.log"
echo '--- fallback warning count in new Worker log ---'; grep -c "Trusted attachment finalization RPC unavailable" "$LOG/lane6-new-worker-reversed.log" || true

echo '--- old Worker on reversed DB (rollback completes) ---'
"$ROOT/scripts/worker_ctl.sh" start old > "$LOG/lane6-worker-start-old-reversed.log" 2>&1; echo "start-old EXIT=$?"
sleep 1
run_env EXPECT=full SMOKE_LABEL=old-worker-reversed-db R2_CHECK_DIR="$ROOT/old-worker-extract/workers/attachments" \
  node "$ROOT/scripts/worker_smoke.mjs" > "$LOG/lane6-old-worker-reversed-smoke.log" 2>&1
echo "old-worker-reversed EXIT=$?"; cat "$LOG/lane6-old-worker-reversed-smoke.log"
cp "$LOG/worker-old.log" "$LOG/lane6-old-worker-reversed.log"
echo "LANE5_6B DONE"

echo; echo '=== LANE 6 RECOVERY: clean reset back to migrated state ==='
supabase db reset --workdir "$ROOT/workdir" --yes > "$LOG/lane6-recovery-reset.log" 2>&1; echo "recovery-reset EXIT=$?"; tail -4 "$LOG/lane6-recovery-reset.log"
"${PSQL[@]}" -Atc "
select 'migrations=' || count(*) || ' max=' || max(version) from supabase_migrations.schema_migrations;
select 'queue=' || count(*) from public.account_deletion_requests;
select 'users=' || count(*) from auth.users;
select 'trusted_rpc=' || count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';
select 'core=' || count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='notelikeus_internal' and p.proname='finalize_note_attachment_put_core';
select 'legacy7_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE');
select 'legacy7_svc=' || has_function_privilege('service_role','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE');
select 'legacy7_anon=' || has_function_privilege('anon','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','EXECUTE');
select 'legacy6_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,text)','EXECUTE');
select 'worker_rpc_svc=' || has_function_privilege('service_role','public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)','EXECUTE');
select 'worker_rpc_auth=' || has_function_privilege('authenticated','public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)','EXECUTE');
" | tee "$LOG/lane6-final-state.txt"
echo '--- migration list (expect no pending) ---'
supabase migration list --workdir "$ROOT/workdir" 2>/dev/null | tail -5 | tee "$LOG/lane6-final-migration-list.txt"
echo '--- final clean pgTAP ---'
supabase test db --workdir "$ROOT/workdir" > "$LOG/lane6-final-pgtap-clean.log" 2>&1; echo "final-pgtap EXIT=$?"; grep -E 'Files=|Tests=|Result:|not ok' "$LOG/lane6-final-pgtap-clean.log" | tail -5
echo '--- start new Worker in final clean migrated state for Rust live window ---'
"$ROOT/scripts/worker_ctl.sh" start new > "$LOG/lane6-worker-start-final.log" 2>&1; echo "start-new-final EXIT=$?"
sleep 1
curl -s -o /dev/null -w 'final worker HTTP %{http_code}\n' --max-time 10 http://127.0.0.1:8787/v1/account
echo "LANE5_6B DONE"
