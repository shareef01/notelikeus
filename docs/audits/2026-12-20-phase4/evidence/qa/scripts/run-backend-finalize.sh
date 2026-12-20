#!/usr/bin/env bash
# Finish backend spot-check: account-deletion E2E (PATH-fixed), reversal spot-check, restore migrated state.
set -uo pipefail
REPO=/home/shareef01/Development/Projects/Active/Notelikeus
WWT=/mnt/dev-data/archive/notelikeus-p4qa/candidate-worktree
QA=/tmp/notelikeus-phase4-qa
WD=/mnt/dev-data/archive/notelikeus-p4qa/workdir
O="$QA/logs/backend-spotcheck"
C=supabase_db_notelikeus-p4qa
PSQL="docker exec -i $C psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA"
SUPABASE="$REPO/node_modules/.bin/supabase"
WRANGLER_DIR="$(dirname "$(ls ~/.npm/_npx/*/node_modules/.bin/wrangler | head -1)")"
export PATH="$WRANGLER_DIR:$PATH"
EVB="$REPO/docs/audits/2026-12-20-phase3/evidence/backend/scripts"
SUM="$O/SUMMARY-FINALIZE.txt"; : > "$SUM"
note() { echo "$*" | tee -a "$SUM"; }
set -a; . "$QA/qa-supabase.env"; set +a

note "finalize start $(date -Is)"
# Guard: DB should still be migrated state (reversal never applied earlier)
$PSQL -c "select 'worker_rpc='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker'; select 'legacy7_auth='||has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute');" | tee -a "$SUM"

note "=== account-deletion E2E (real Worker 8796, --test-scheduled, local R2; PATH fixed) ==="
( cd "$QA/wscripts" && API_URL="$API_URL" ANON_KEY="$ANON_KEY" SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" WORKER_URL=http://127.0.0.1:8796 node account-deletion-e2e.p4qa.mjs > "$O/account-deletion-e2e.log" 2>&1; echo "account-deletion exit=$?" ) | tee -a "$SUM"
tail -6 "$O/account-deletion-e2e.log" | tee -a "$SUM"

note "=== reversal spot-check on p4qa (temporary; not a migration; qa container only) ==="
$PSQL -f "$EVB/reversal_DB02_temporary.sql" > "$O/reversal-apply.log" 2>&1; note "reversal apply exit=$?"; tail -2 "$O/reversal-apply.log" | tee -a "$SUM"
$PSQL -f "$EVB/reversal_verify.sql" > "$QA/evidence/backend/reversal-spotcheck-verify.txt" 2>&1; tail -20 "$QA/evidence/backend/reversal-spotcheck-verify.txt" | tee -a "$SUM"
$PSQL -f "$EVB/reopened_trust_demo.sql" > "$QA/evidence/backend/reversal-spotcheck-reopened-trust.txt" 2>&1; grep -E 'direct finalize|att-legacy' "$QA/evidence/backend/reversal-spotcheck-reopened-trust.txt" | tee -a "$SUM"

note "=== new Worker (8796) fallback on reversed DB ==="
email="qa3-rev-$(date +%s)@notelikeus.test"; password="$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
created="$(curl -sS -X POST "$API_URL/auth/v1/admin/users" -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\",\"email_confirm\":true}")"
uid="$(printf '%s' "$created" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("id",""))')"
token="$(curl -sS -X POST "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\"}" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("access_token",""))')"
note "synthetic owner=$uid token_present=$([ -n "$token" ] && echo yes || echo no)"
seed="$(curl -sS -X POST "$API_URL/rest/v1/rpc/apply_note_change" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d '{"p_note_id":"1","p_local_id":1,"p_base_revision":null,"p_title":"reversal note","p_content":"body","p_client_timestamp":100,"p_color":1,"p_is_pinned":false,"p_is_archived":false,"p_is_trashed":false,"p_position":0,"p_reminder_timestamp":null,"p_labels":[],"p_checklist":[]}')"
note "seed note: $(printf '%s' "$seed" | head -c 120)"
printf '\x89PNG\r\n\x1a\nreversal-test-12' > /tmp/qa3-rev.png
sha="$(sha256sum /tmp/qa3-rev.png | cut -d' ' -f1)"; bytes=$(wc -c < /tmp/qa3-rev.png)
up="$(curl -sS -m 20 -o "$O/reversal-worker-put.out" -w '%{http_code}' -X PUT "http://127.0.0.1:8796/v2/attachments/1/rev-att-1" -H "Authorization: Bearer $token" -H 'Content-Type: image/png' -H "X-Content-SHA256: $sha" --data-binary @/tmp/qa3-rev.png)"
note "new Worker PUT on reversed DB: HTTP $up body=$(head -c 160 "$O/reversal-worker-put.out") (sent bytes=$bytes)"
$PSQL -c "select 'rev_row='||coalesce(string_agg(size_bytes||'|'||mime_type,';'),'none') from note_attachments where owner_id='$uid';" | tee -a "$SUM"
note "fallback warning count in Worker log=$(grep -c 'Trusted attachment finalization RPC unavailable; using the legacy user-token finalize' "$QA/logs/wrangler-dev.log")"

note "=== restore migrated state: clean reset (absolute CLI path) ==="
(cd "$REPO" && "$SUPABASE" db reset --workdir "$WD" --yes > "$O/final-reset.log" 2>&1); note "final clean reset exit=$?"
$PSQL -c "select 'migrations='||count(*) from supabase_migrations.schema_migrations; select 'queue_rows='||count(*) from account_deletion_requests; select 'trusted_rpc='||count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker'; select 'legacy7_auth='||has_function_privilege('authenticated','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute'); select 'legacy7_svc='||has_function_privilege('service_role','public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)','execute');" | tee -a "$SUM"
note "finalize DONE $(date -Is)"
