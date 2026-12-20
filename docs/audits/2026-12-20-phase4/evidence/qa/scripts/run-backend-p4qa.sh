#!/usr/bin/env bash
# Independent backend regression spot-check on the isolated p4qa stack (candidate 632f12ed).
# No hosted access; owner DB 54325 untouched. Lifecycle/account-deletion E2E are NOT re-run here
# (Agent 2 evidence reviewed; p4qa E2E known flaky under host load) — this covers clean+dirty pgTAP,
# OBS-6 red/green, races+controls, DB-02 abuse, guards/allowlist, DB-04 REST boundary.
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
WWT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree
BULK=/mnt/dev-data/archive/notelikeus-p4qa
WD="$BULK/workdir"
QA=/tmp/notelikeus-phase4-qa
C=supabase_db_notelikeus-p4qa
PSQL="docker exec -i $C psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA"
O="$QA/logs/backend-spotcheck"
mkdir -p "$O" "$QA/evidence/backend"
SUM="$O/SUMMARY.txt"; : > "$SUM"
note() { echo "$*" | tee -a "$SUM"; }
step() { echo "" | tee -a "$SUM"; echo "===== $* =====" | tee -a "$SUM"; }
ident=$($PSQL -c "select current_database()||'|tables='||(select count(*) from pg_tables where schemaname='public');" 2>/dev/null || echo MISSING)
[ "$ident" != MISSING ] || { echo "FATAL p4qa DB unreachable"; exit 2; }
SHA="$(git -C "$WWT" rev-parse HEAD)"
note "independent backend spot-check $(date -Is) candidate=$SHA container=$C ident=$ident"
cd "$REPO"

step "A clean reset + full pgTAP"
node_modules/.bin/supabase db reset --workdir "$WD" --yes > "$O/clean-reset.log" 2>&1; note "clean reset exit=$?"
$PSQL -c "select 'migrations='||count(*) from supabase_migrations.schema_migrations; select 'public_tables='||count(*) from pg_tables where schemaname='public'; select 'queue_rows='||count(*) from account_deletion_requests; select 'worker_rpc='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';" | tee -a "$SUM"
node_modules/.bin/supabase test db --workdir "$WD" > "$O/pgtap-clean.log" 2>&1; note "clean pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$O/pgtap-clean.log" | tee -a "$SUM"

step "B OBS-6 dirty stack: old-tests RED, fixed-tests GREEN, synthetic rows preserved"
$PSQL <<'SQL'
begin;
select notelikeus_internal.begin_sync_mutation();
insert into public.account_deletion_requests (owner_id, requested_at, last_attempted_at) values
 ('9a000000-0000-4000-8000-000000000011', now() - interval '90 minutes', null),
 ('9a000000-0000-4000-8000-000000000012', now() - interval '45 minutes', null),
 ('9a000000-0000-4000-8000-000000000013', now() - interval '20 minutes', now() - interval '10 minutes')
on conflict (owner_id) do nothing;
select notelikeus_internal.end_sync_mutation();
commit;
SQL
FPR="select count(*)||'|'||md5(string_agg(row_to_json(t)::text, '|' order by t.owner_id)) from (select * from public.account_deletion_requests where owner_id::text like '9a000000-%') t;"
$PSQL -c "$FPR" | tee "$QA/evidence/backend/obs6-spotcheck-before.txt"
git -C "$WWT" show bcc491e2:supabase/tests/database/000-setup-test-helpers.sql > "$WD/supabase/tests/database/000-setup-test-helpers.sql"
git -C "$WWT" show bcc491e2:supabase/tests/database/notelikeus_account_deletion.test.sql > "$WD/supabase/tests/database/notelikeus_account_deletion.test.sql"
node_modules/.bin/supabase test db --workdir "$WD" > "$O/pgtap-dirty-OLD-tests.log" 2>&1; note "dirty OLD-tests pgTAP exit=$? (expect non-zero)"
grep -E "Files=|Result:|not ok|Failed tests" "$O/pgtap-dirty-OLD-tests.log" | tee -a "$SUM"
rm -rf "$WD/supabase/tests"
git -C "$WWT" archive HEAD supabase/tests | tar -x -C "$WD"
node_modules/.bin/supabase test db --workdir "$WD" > "$O/pgtap-dirty-FIXED-tests.log" 2>&1; note "dirty FIXED-tests pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$O/pgtap-dirty-FIXED-tests.log" | tee -a "$SUM"
$PSQL -c "$FPR" | tee "$QA/evidence/backend/obs6-spotcheck-after.txt"
diff -q "$QA/evidence/backend/obs6-spotcheck-before.txt" "$QA/evidence/backend/obs6-spotcheck-after.txt" >/dev/null && note "OBS-6 dirty rows preserved byte-identical: YES" || note "OBS-6 dirty rows preserved byte-identical: NO"

step "C races + negative controls + DB-02 abuse"
cd "$WWT"
export NOTELIKEUS_DB_CONTAINER="$C"
for r in attachment-finalize-delete-race note-write-race wipe-lock-race; do
  bash "scripts/ops/$r.test.sh" > "$O/race-$r.log" 2>&1
  note "race $r exit=$? ok=$(grep -cE '^ok|ok:' "$O/race-$r.log") fail=$(grep -cE '^FAIL|FAIL:' "$O/race-$r.log")"
done
ATTACHMENT_RACE_CONTROL=note-lock bash scripts/ops/attachment-finalize-delete-race.test.sh > "$O/race-control-note-lock.log" 2>&1
note "control note-lock exit=$? (0=caught) caught-lines=$(grep -cE 'was caught' "$O/race-control-note-lock.log")"
ATTACHMENT_RACE_CONTROL=finalize-locks bash scripts/ops/attachment-finalize-delete-race.test.sh > "$O/race-control-finalize-locks.log" 2>&1
note "control finalize-locks exit=$? (0=caught) caught-lines=$(grep -cE 'was caught' "$O/race-control-finalize-locks.log")"
bash "$QA/scripts/db01-db02-final-race.sh" > "$O/race-db01-db02.log" 2>&1; note "db01-db02 race exit=$? ok=$(grep -c '^ok' "$O/race-db01-db02.log") fail=$(grep -c '^FAIL' "$O/race-db01-db02.log")"
DB01_CONTROL=1 bash "$QA/scripts/db01-db02-final-race.sh" > "$O/race-db01-db02-control.log" 2>&1; note "db01-db02 control exit=$? expected-fail-lines=$(grep -c '^FAIL' "$O/race-db01-db02-control.log")"
QA_ENV_FILE="$QA/qa-supabase.env" DB_CONTAINER="$C" WORKER_URL=http://127.0.0.1:8796 bash "$QA/scripts/db02-abuse.sh" > "$O/db02-abuse.log" 2>&1
note "db02-abuse exit=$? ok=$(grep -c '^ok:' "$O/db02-abuse.log") fail=$(grep -c '^FAIL:' "$O/db02-abuse.log")"
grep -E '^FAIL:' "$O/db02-abuse.log" | tee -a "$SUM" || true

step "D guards + allowlist positive/negative"
cd "$WWT"
bash scripts/ops/require-migrations-applied.test.sh > "$O/guard-require-migrations.log" 2>&1; note "require-migrations-applied.test.sh exit=$? passes=$(grep -cE '^ok|PASS' "$O/guard-require-migrations.log") fails=$(grep -cE '^not ok|FAIL' "$O/guard-require-migrations.log")"
node --test scripts/ops/attachments-worker-deploy.test.mjs > "$O/guard-worker-deploy.log" 2>&1; note "attachments-worker-deploy.test.mjs exit=$?"
HDR=$'        Local         |        Remote         |      Time\n----------------------+-----------------------+----------------'
row() { if [ "$2" = pending ]; then echo " $1 |                       | 2026-12-20 00:00:00"; else echo " $1 | $1 | 2026-12-20 00:00:00"; fi; }
ALL=$(printf '%s\n' "$HDR" "$(row 20261220000000 applied)" "$(row 20261220010000 applied)" "$(row 20261220020000 applied)")
P1=$(printf '%s\n' "$HDR" "$(row 20261220000000 applied)" "$(row 20261220010000 pending)" "$(row 20261220020000 applied)")
P2=$(printf '%s\n' "$HDR" "$(row 20261220000000 applied)" "$(row 20261220010000 pending)" "$(row 20261220020000 pending)")
PD=$(printf '%s\n' "$HDR" "$(row 20261220000000 applied)" "$(row 20261220010000 applied)" "$(row 20261220020000 applied)" "$(row 20261221000000 pending)")
{ echo "=== independent allowlist guard checks $(date -Is) tree=$(git rev-parse HEAD) ==="
  echo "$ALL" | bash scripts/ops/require-migrations-applied.sh > "$O/guard-allow-all-applied.log" 2>&1; echo "all-applied exit=$? (expect 0)"
  echo "$P1" | bash scripts/ops/require-migrations-applied.sh > "$O/guard-allow-pending-noflag.log" 2>&1; echo "pending-no-allow exit=$? (expect 1)"
  echo "$P1" | bash scripts/ops/require-migrations-applied.sh --allow 20261220010000 > "$O/guard-allow-pending-one.log" 2>&1; echo "pending --allow 010000 exit=$? (expect 0)"
  echo "$P2" | bash scripts/ops/require-migrations-applied.sh --allow 20261220010000,20261220020000 > "$O/guard-allow-pending-two.log" 2>&1; echo "pending --allow 010000,020000 exit=$? (expect 0)"
  echo "$P2" | bash scripts/ops/require-migrations-applied.sh --allow 20261220010000 > "$O/guard-allow-incomplete.log" 2>&1; echo "incomplete --allow exit=$? (expect 1)"
  echo "$PD" | bash scripts/ops/require-migrations-applied.sh --allow 20261221000000 > "$O/guard-allow-disallowed.log" 2>&1; echo "non-compatible --allow exit=$? (expect 1)"
  echo "$ALL" | bash scripts/ops/require-migrations-applied.sh --allow 20261220010000 > "$O/guard-allow-not-pending.log" 2>&1; echo "allow-not-pending exit=$? (expect 1)"
} | tee "$O/guard-allowlist-summary.txt"

step "E DB-04 pull_changes limit boundary via PostgREST (independent)"
set -a; . "$QA/qa-supabase.env"; set +a
EMAIL="qa4-db04-$(date +%s)@notelikeus.test"; PW="e2e-password-123"
curl -sS -X POST "$API_URL/auth/v1/admin/users" -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\",\"email_confirm\":true}" > "$O/db04-user.json"
TOKEN=$(curl -sS -X POST "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}" | python3 -c "import sys,json; print(json.load(sys.stdin).get('access_token',''))")
note "db04 synthetic token acquired=$([ -n "$TOKEN" ] && echo yes || echo no)"
for i in 1 2 3; do
  curl -sS -X POST "$API_URL/rest/v1/rpc/apply_note_change" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "{\"p_note_id\":\"$i\",\"p_local_id\":$i,\"p_base_revision\":null,\"p_title\":\"DB04 $i\",\"p_content\":\"b\",\"p_client_timestamp\":$((100*i)),\"p_color\":0,\"p_is_pinned\":false,\"p_is_archived\":false,\"p_is_trashed\":false,\"p_position\":0,\"p_reminder_timestamp\":null,\"p_labels\":[],\"p_checklist\":[]}" > /dev/null
done
for pair in "null:null" "0:0" "-5:-5" "1:1" "2:2" "3:3" "1001:1001" "2000000:2000000"; do
  label="${pair%%:*}"; val="${pair##*:}"
  resp=$(curl -sS -X POST "$API_URL/rest/v1/rpc/pull_changes" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "{\"p_after_revision\":0,\"p_limit\":$val}")
  echo "$resp" | python3 -c "import sys,json; d=json.load(sys.stdin); print('db04 p_limit=$label returned=%d has_more=%r typeof=%s' % (len(d.get('changes',[])), d.get('has_more'), type(d.get('has_more')).__name__))" | tee -a "$SUM"
done
note "DONE $(date -Is)"
