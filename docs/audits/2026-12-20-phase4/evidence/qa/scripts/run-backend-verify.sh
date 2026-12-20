#!/usr/bin/env bash
# Independent Phase 3 backend verification on the disposable notelikeus-p4qa stack.
# Candidate committed tree: 0ad1445e (backend candidate 426f4e73; no supabase/worker-src changes after).
# Never touches owner DB (54325), p3bt, or hosted systems.
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
WWT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree
BULK=/mnt/dev-data/archive/notelikeus-p4qa
WD="$BULK/workdir"
QA=/tmp/notelikeus-phase4-qa
C=supabase_db_notelikeus-p4qa
PSQL="docker exec -i $C psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA"
SHA=$(git -C "$WWT" rev-parse HEAD)
mkdir -p "$QA/logs/backend" "$QA/evidence/backend"
SUMMARY="$QA/logs/backend/SUMMARY.txt"
: > "$SUMMARY"
note() { echo "$*" | tee -a "$SUMMARY"; }
step() { echo "" | tee -a "$SUMMARY"; echo "===== $* =====" | tee -a "$SUMMARY"; }

# Safety: verify identity before any mutation.
ident=$($PSQL -c "select current_database()||'|'||(select count(*) from pg_tables where schemaname='public');" 2>/dev/null || echo "MISSING")
if [[ "$ident" == "MISSING" ]]; then echo "FATAL: p4qa DB container $C not reachable"; exit 2; fi
if ! docker ps --format '{{.Names}}' | grep -qx "$C"; then echo "FATAL: $C not running"; exit 2; fi
note "backend verification start $(date -Is) candidate_sha=$SHA backend_sha=426f4e73 container=$C ident=$ident"

step "A. refresh workdir supabase tree from committed 0ad1445e + adapted p4qa config"
rm -rf "$WD/supabase"
(cd "$BULK" && true)
git -C "$WWT" archive "$SHA" supabase | tar -x -C "$WD"
python3 - "$WD/supabase/config.toml" <<'PY'
import sys
p=sys.argv[1]; s=open(p).read()
repl=[('project_id = "notelikeus"','project_id = "notelikeus-p4qa"'),
      ('port = 54326','port = 62326'),('port = 54325','port = 62325'),
      ('shadow_port = 54320','shadow_port = 62320'),('port = 54329','port = 62329'),
      ('port = 54328','port = 62328'),('port = 54324','port = 62324'),
      ('port = 54327','port = 62327'),('sign_in_sign_ups = 30','sign_in_sign_ups = 1000')]
for old,new in repl:
    assert old in s, old
    s=s.replace(old,new)
open(p,'w').write(s)
PY
note "workdir tests=$(ls "$WD/supabase/tests/database" | wc -l) migrations=$(ls "$WD/supabase/migrations" | wc -l) config_sha=$(sha256sum "$WD/supabase/config.toml" | cut -d' ' -f1)"
git -C "$REPO" diff --stat 426f4e73 "$SHA" -- supabase workers/attachments/src | tee "$QA/logs/backend/candidate-backend-diff.txt" | sed 's/^/  diff: /' >> "$SUMMARY"

step "B. clean migration replay + full pgTAP on candidate tree"
cd "$REPO"
node_modules/.bin/supabase db reset --workdir "$WD" --yes > "$QA/logs/backend/clean-reset.log" 2>&1
note "clean db reset exit=$?"
$PSQL -c "select 'migrations='||count(*) from supabase_migrations.schema_migrations; select 'queue_rows='||count(*) from account_deletion_requests;" | tee -a "$SUMMARY"
node_modules/.bin/supabase test db --workdir "$WD" > "$QA/logs/backend/pgtap-clean.log" 2>&1
note "clean pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$QA/logs/backend/pgtap-clean.log" | tee -a "$SUMMARY"
grep -E "attachment_worker_finalize|account_deletion" "$QA/logs/backend/pgtap-clean.log" | tee -a "$SUMMARY"

step "C. OBS-6 dirty-stack fixture (synthetic unrelated rows) + full pgTAP + preservation"
$PSQL <<'SQL'
begin;
select notelikeus_internal.begin_sync_mutation();
insert into public.account_deletion_requests (owner_id, requested_at, last_attempted_at) values
 ('9a000000-0000-4000-8000-000000000001', now() - interval '90 minutes', null),
 ('9a000000-0000-4000-8000-000000000002', now() - interval '45 minutes', null),
 ('9a000000-0000-4000-8000-000000000003', now() - interval '20 minutes', now() - interval '10 minutes')
on conflict (owner_id) do nothing;
select notelikeus_internal.end_sync_mutation();
commit;
SQL
FPR_QUERY="select count(*)||'|'||md5(string_agg(row_to_json(t)::text, '|' order by t.owner_id)) from (select * from public.account_deletion_requests where owner_id::text like '9a000000-%') t;"
$PSQL -c "$FPR_QUERY" | tee "$QA/evidence/backend/obs6-dirty-fingerprint-before.txt" | sed 's/^/  before: /' | tee -a "$SUMMARY"
node_modules/.bin/supabase test db --workdir "$WD" > "$QA/logs/backend/pgtap-dirty.log" 2>&1
note "dirty pgTAP exit=$?"
grep -E "Files=|Result:|not ok|Failed tests" "$QA/logs/backend/pgtap-dirty.log" | tee -a "$SUMMARY"
$PSQL -c "$FPR_QUERY" | tee "$QA/evidence/backend/obs6-dirty-fingerprint-after.txt" | sed 's/^/  after:  /' | tee -a "$SUMMARY"
if diff -q "$QA/evidence/backend/obs6-dirty-fingerprint-before.txt" "$QA/evidence/backend/obs6-dirty-fingerprint-after.txt" >/dev/null; then note "OBS-6 unrelated rows preserved byte-identical: YES"; else note "OBS-6 unrelated rows preserved byte-identical: NO"; fi
$PSQL -c "select count(*) from account_deletion_requests;" | sed 's/^/  total_queue_rows=/'

step "D. committed races + negative controls (DB container $C)"
cd "$WWT"
for r in attachment-finalize-delete-race note-write-race wipe-lock-race; do
  NOTELIKEUS_DB_CONTAINER="$C" bash "scripts/ops/$r.test.sh" > "$QA/logs/backend/race-$r.log" 2>&1
  note "race $r exit=$? :: $(grep -cE '^ok|^PASS|ok:' "$QA/logs/backend/race-$r.log") ok-lines; failures=$(grep -cE '^FAIL|FAIL:' "$QA/logs/backend/race-$r.log")"
done
NOTELIKEUS_DB_CONTAINER="$C" ATTACHMENT_RACE_CONTROL=note-lock bash scripts/ops/attachment-finalize-delete-race.test.sh > "$QA/logs/backend/race-control-note-lock.log" 2>&1
note "control note-lock exit=$? (expected 0 = control caught); FAIL lines=$(grep -cE 'FAIL|expected' "$QA/logs/backend/race-control-note-lock.log")"
NOTELIKEUS_DB_CONTAINER="$C" ATTACHMENT_RACE_CONTROL=finalize-locks bash scripts/ops/attachment-finalize-delete-race.test.sh > "$QA/logs/backend/race-control-finalize-locks.log" 2>&1
note "control finalize-locks exit=$? (expected 0 = control caught); FAIL lines=$(grep -cE 'FAIL|expected' "$QA/logs/backend/race-control-finalize-locks.log")"
NOTELIKEUS_DB_CONTAINER="$C" bash "$QA/scripts/db01-db02-final-race.sh" > "$QA/logs/backend/race-db01-db02.log" 2>&1
note "db01-db02 race exit=$? :: $(grep -c '^ok' "$QA/logs/backend/race-db01-db02.log") ok / $(grep -c '^FAIL' "$QA/logs/backend/race-db01-db02.log") fail"
NOTELIKEUS_DB_CONTAINER="$C" DB01_CONTROL=1 bash "$QA/scripts/db01-db02-final-race.sh" > "$QA/logs/backend/race-db01-db02-control.log" 2>&1
note "db01-db02 control exit=$? :: $(grep -c '^FAIL' "$QA/logs/backend/race-db01-db02-control.log") expected-fail-lines"

step "E. DB-02 direct-RPC abuse + Worker real-byte metadata"
QA_ENV_FILE="$QA/qa-supabase.env" DB_CONTAINER="$C" WORKER_URL=http://127.0.0.1:8796 bash "$QA/scripts/db02-abuse.sh" > "$QA/logs/backend/db02-abuse.log" 2>&1
note "db02-abuse exit=$? :: ok=$(grep -c '^ok:' "$QA/logs/backend/db02-abuse.log") fail=$(grep -c '^FAIL:' "$QA/logs/backend/db02-abuse.log")"
grep -E '^FAIL:' "$QA/logs/backend/db02-abuse.log" | tee -a "$SUMMARY" || true

step "F. Worker unit/typecheck/lint + guard tests"
( cd "$WWT/workers/attachments" && npm run test > "$QA/logs/backend/worker-test.log" 2>&1; echo "test exit=$?" ) | tee -a "$SUMMARY"
( cd "$WWT/workers/attachments" && npm run typecheck > "$QA/logs/backend/worker-typecheck.log" 2>&1; echo "typecheck exit=$?" ) | tee -a "$SUMMARY"
( cd "$WWT/workers/attachments" && npm run lint > "$QA/logs/backend/worker-lint.log" 2>&1; echo "lint exit=$?" ) | tee -a "$SUMMARY"
grep -E "Test Files|Tests " "$QA/logs/backend/worker-test.log" | tail -2 | tee -a "$SUMMARY"
( cd "$WWT" && bash scripts/ops/require-migrations-applied.test.sh > "$QA/logs/backend/guard-migrations.log" 2>&1; echo "guard-migrations exit=$?" ) | tee -a "$SUMMARY"
grep -cE '^ok|ok ' "$QA/logs/backend/guard-migrations.log" | sed 's/^/  guard-migrations ok-lines=/' | tee -a "$SUMMARY"
( cd "$WWT" && node --test scripts/ops/attachments-worker-deploy.test.mjs > "$QA/logs/backend/guard-worker-deploy.log" 2>&1; echo "guard-worker-deploy exit=$?" ) | tee -a "$SUMMARY"

step "G. Worker lifecycle E2E + account-deletion E2E (Worker 8796, local R2)"
( cd "$QA/wscripts" && node lifecycle.e2e.p4qa.mjs > "$QA/logs/backend/lifecycle-e2e.log" 2>&1; echo "lifecycle exit=$?" ) | tee -a "$SUMMARY"
tail -4 "$QA/logs/backend/lifecycle-e2e.log" | tee -a "$SUMMARY"
( set -a; . "$QA/qa-supabase.env"; set +a; cd "$QA/wscripts" && API_URL="$API_URL" ANON_KEY="$ANON_KEY" SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" WORKER_URL=http://127.0.0.1:8796 node account-deletion-e2e.p4qa.mjs > "$QA/logs/backend/account-deletion-e2e.log" 2>&1; echo "account-deletion exit=$?" ) | tee -a "$SUMMARY"
grep -E "checks|FAIL|failures" "$QA/logs/backend/account-deletion-e2e.log" | tail -4 | tee -a "$SUMMARY"

step "H. re-check pgTAP on dirty queue after E2E (post-E2E OBS-6 evidence)"
$PSQL -c "select 'queue_rows_after_e2e='||count(*) from account_deletion_requests;" | tee -a "$SUMMARY"
node_modules/.bin/supabase test db --workdir "$WD" > "$QA/logs/backend/pgtap-post-e2e.log" 2>&1
note "post-E2E pgTAP exit=$? :: $(grep -E 'Files=|Result:' "$QA/logs/backend/pgtap-post-e2e.log" | tr '\n' ' ')"

step "DONE $(date -Is)"
