#!/usr/bin/env bash
# Compressed independent backend spot-check on notelikeus-p4qa (candidate 0ad1445e; backend 426f4e73).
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
ident=$($PSQL -c "select current_database()||'|'||(select count(*) from pg_tables where schemaname='public');" 2>/dev/null || echo MISSING)
[ "$ident" != MISSING ] || { echo "FATAL p4qa DB unreachable"; exit 2; }
[ "$(git -C "$WWT" rev-parse HEAD)" = "0ad1445e453a8171ca02e559c5db320ba8d6bca9" ] || { echo "FATAL worktree not candidate"; exit 2; }
note "independent backend spot-check $(date -Is) candidate=$(git -C "$WWT" rev-parse HEAD) backend_commit=426f4e73 container=$C ident=$ident"

step "A refresh workdir from committed candidate supabase tree"
rm -rf "$WD/supabase"
git -C "$WWT" archive HEAD supabase | tar -x -C "$WD"
python3 - "$WD/supabase/config.toml" <<'PY'
import sys
p=sys.argv[1]; s=open(p).read()
for old,new in [('project_id = "notelikeus"','project_id = "notelikeus-p4qa"'),('port = 54326','port = 62326'),('port = 54325','port = 62325'),('shadow_port = 54320','shadow_port = 62320'),('port = 54329','port = 62329'),('port = 54328','port = 62328'),('port = 54324','port = 62324'),('port = 54327','port = 62327'),('sign_in_sign_ups = 30','sign_in_sign_ups = 1000')]:
    assert old in s, old
    s=s.replace(old,new)
open(p,'w').write(s)
PY
note "workdir migrations=$(ls "$WD/supabase/migrations" | wc -l) tests=$(ls "$WD/supabase/tests/database" | wc -l) diff_426f4e73..HEAD=$(git -C "$REPO" diff --stat 426f4e73 HEAD -- supabase workers/attachments/src | wc -l) lines"

step "B clean reset + full pgTAP"
cd "$REPO"
node_modules/.bin/supabase db reset --workdir "$WD" --yes > "$O/clean-reset.log" 2>&1; note "clean reset exit=$?"
$PSQL -c "select 'migrations='||count(*) from supabase_migrations.schema_migrations; select 'queue_rows='||count(*) from account_deletion_requests;" | tee -a "$SUM"
node_modules/.bin/supabase test db --workdir "$WD" > "$O/pgtap-clean.log" 2>&1; note "clean pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$O/pgtap-clean.log" | tee -a "$SUM"
grep -E "attachment_worker_finalize|account_deletion" "$O/pgtap-clean.log" | tee -a "$SUM"

step "C dirty OBS-6 fixture + full pgTAP + preservation"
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
node_modules/.bin/supabase test db --workdir "$WD" > "$O/pgtap-dirty.log" 2>&1; note "dirty pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$O/pgtap-dirty.log" | tee -a "$SUM"
$PSQL -c "$FPR" | tee "$QA/evidence/backend/obs6-spotcheck-after.txt"
diff -q "$QA/evidence/backend/obs6-spotcheck-before.txt" "$QA/evidence/backend/obs6-spotcheck-after.txt" >/dev/null && note "OBS-6 dirty rows preserved byte-identical: YES" || note "OBS-6 dirty rows preserved byte-identical: NO"

step "D races + negative controls + DB-02 abuse"
cd "$WWT"
export NOTELIKEUS_DB_CONTAINER="$C"
for r in attachment-finalize-delete-race note-write-race wipe-lock-race; do
  bash "scripts/ops/$r.test.sh" > "$O/race-$r.log" 2>&1
  note "race $r exit=$? ok=$(grep -cE '^ok|ok:' "$O/race-$r.log") fail=$(grep -cE '^FAIL|FAIL:' "$O/race-$r.log")"
done
ATTACHMENT_RACE_CONTROL=note-lock bash scripts/ops/attachment-finalize-delete-race.test.sh > "$O/race-control-note-lock.log" 2>&1
note "control note-lock exit=$? (0=caught) fail/expected lines=$(grep -cE 'FAIL|expected' "$O/race-control-note-lock.log")"
ATTACHMENT_RACE_CONTROL=finalize-locks bash scripts/ops/attachment-finalize-delete-race.test.sh > "$O/race-control-finalize-locks.log" 2>&1
note "control finalize-locks exit=$? (0=caught) fail/expected lines=$(grep -cE 'FAIL|expected' "$O/race-control-finalize-locks.log")"
bash "$QA/scripts/db01-db02-final-race.sh" > "$O/race-db01-db02.log" 2>&1; note "db01-db02 race exit=$? ok=$(grep -c '^ok' "$O/race-db01-db02.log") fail=$(grep -c '^FAIL' "$O/race-db01-db02.log")"
DB01_CONTROL=1 bash "$QA/scripts/db01-db02-final-race.sh" > "$O/race-db01-db02-control.log" 2>&1; note "db01-db02 control exit=$? expected-fail-lines=$(grep -c '^FAIL' "$O/race-db01-db02-control.log")"
QA_ENV_FILE="$QA/qa-supabase.env" DB_CONTAINER="$C" WORKER_URL=http://127.0.0.1:8796 bash "$QA/scripts/db02-abuse.sh" > "$O/db02-abuse.log" 2>&1
note "db02-abuse exit=$? ok=$(grep -c '^ok:' "$O/db02-abuse.log") fail=$(grep -c '^FAIL:' "$O/db02-abuse.log")"
grep -E '^FAIL:' "$O/db02-abuse.log" | tee -a "$SUM" || true

step "E Worker lifecycle + account-deletion E2E (Worker 8796, local R2)"
( cd "$QA/wscripts" && node lifecycle.e2e.p4qa.mjs > "$O/lifecycle-e2e.log" 2>&1; echo "lifecycle exit=$?" ) | tee -a "$SUM"
tail -3 "$O/lifecycle-e2e.log" | tee -a "$SUM"
( set -a; . "$QA/qa-supabase.env"; set +a; cd "$QA/wscripts" && API_URL="$API_URL" ANON_KEY="$ANON_KEY" SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" WORKER_URL=http://127.0.0.1:8796 node account-deletion-e2e.p4qa.mjs > "$O/account-deletion-e2e.log" 2>&1; echo "account-deletion exit=$?" ) | tee -a "$SUM"
grep -E "checks|failures|FAIL" "$O/account-deletion-e2e.log" | tail -3 | tee -a "$SUM"

step "F reversal SQL spot-check on p4qa (temporary; then clean reset restores migrated state)"
$PSQL -f "$REPO/docs/audits/2026-12-20-phase3/evidence/backend/scripts/reversal_DB02_temporary.sql" > "$O/reversal-apply.log" 2>&1; note "reversal apply exit=$?"
$PSQL -c "select 'worker_rpc='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker'; select 'core='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='notelikeus_internal' and p.proname='finalize_note_attachment_put_core'; select 'legacy7_auth='||has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute'); select 'legacy7_svc='||has_function_privilege('service_role','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute');" | tee "$QA/evidence/backend/reversal-spotcheck-acl.txt" | tee -a "$SUM"
# new Worker fallback on reversed DB: create synthetic user via admin API, upload tiny PNG through Worker 8796
SVC="$(grep -E '^SERVICE_ROLE_KEY=' "$QA/qa-supabase.env" | cut -d= -f2- | tr -d '"')"
API="$(grep -E '^API_URL=' "$QA/qa-supabase.env" | cut -d= -f2- | tr -d '"')"
ANON="$(grep -E '^ANON_KEY=' "$QA/qa-supabase.env" | cut -d= -f2- | tr -d '"')"
EMAIL="qa3-rev-$(date +%s)@example.com"; PW="e2e-password-123"
curl -sS -X POST "$API/auth/v1/admin/users" -H "apikey: $SVC" -H "Authorization: Bearer $SVC" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\",\"email_confirm\":true}" > /dev/null
TOKEN=$(curl -sS -X POST "$API/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
printf '\x89PNG\r\n\x1a\nrevtestrevtest' > /tmp/rev.png
SHA=$(sha256sum /tmp/rev.png | cut -d' ' -f1)
# note id 1 must exist for the owner; create one via apply_note_change (legacy RPC)
curl -sS -X POST "$API/rest/v1/rpc/apply_note_change" -H "apikey: $ANON" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"p_note_id":"1","p_title":"rev note","p_content":"x","p_timestamp":1700000000000,"p_base_revision":0,"p_color":0,"p_is_pinned":false,"p_is_archived":false,"p_is_trashed":false,"p_position":0,"p_reminder_timestamp":null,"p_deleted_at":null,"p_attachments":[],"p_checklist":[],"p_labels":[]}' > "$O/reversal-create-note.out" 2>&1 || true
UP=$(curl -sS -m 20 -o "$O/reversal-worker-put.out" -w '%{http_code}' -X PUT "http://127.0.0.1:8796/v2/attachments/1/rev-att-1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: image/png' -H "X-Content-SHA256: $SHA" --data-binary @/tmp/rev.png)
note "new Worker on reversed DB: PUT HTTP $UP body=$(head -c 120 "$O/reversal-worker-put.out")"
$PSQL -c "select 'rev_row='||coalesce(string_agg(size_bytes||'|'||mime_type,';'),'none') from note_attachments a join auth.users u on u.id=a.owner_id where u.email='$EMAIL';" | tee -a "$SUM"
grep -c 'Trusted attachment finalization RPC unavailable; using the legacy user-token finalize' /tmp/notelikeus-phase4-qa/logs/wrangler-dev.log | sed 's/^/fallback-warning-count=/' | tee -a "$SUM"
# restore migrated state
node_modules/.bin/supabase db reset --workdir "$WD" --yes > "$O/final-reset.log" 2>&1; note "final clean reset exit=$?"
$PSQL -c "select 'migrations='||count(*) from supabase_migrations.schema_migrations; select 'trusted_rpc='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker'; select 'legacy7_auth='||has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute'); select 'legacy7_svc='||has_function_privilege('service_role','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute');" | tee -a "$SUM"
note "DONE $(date -Is)"
