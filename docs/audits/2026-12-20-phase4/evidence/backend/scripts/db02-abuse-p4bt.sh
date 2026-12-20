#!/usr/bin/env bash
# DB-02 independent abuse checks against the isolated QA stack + local Worker.
# Proves an authenticated owner can no longer write attachment metadata through the old finalize
# RPCs (7-arg and 6-arg), and that the Worker path records the real byte count / MIME.
#
# Env: QA_ENV_FILE (default /mnt/dev-data/archive/notelikeus-p4bt/stack.env)
#      DB_CONTAINER (default supabase_db_notelikeus-p4bt)
#      WORKER_URL (default http://127.0.0.1:8787)
set -uo pipefail
qa_env="${QA_ENV_FILE:-/mnt/dev-data/archive/notelikeus-p4bt/stack.env}"
db_container="${DB_CONTAINER:-supabase_db_notelikeus-p4bt}"
worker_url="${WORKER_URL:-http://127.0.0.1:8787}"
eval "$(grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' "$qa_env" | sed 's/^/export /; s/"//g')"

failures=0
check() { if [[ "$2" == "$3" ]]; then echo "ok: $1 ($3)"; else echo "FAIL: $1 (expected '$2', got '$3')"; failures=$((failures + 1)); fi; }
check_denied() { if [[ "$2" == "401" || "$2" == "403" ]]; then echo "ok: $1 (HTTP $2)"; else echo "FAIL: $1 (expected 401/403, got '$2')"; failures=$((failures + 1)); fi; }
psql_db() { docker exec -i "$db_container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

email="db02-abuse-$(date +%s)-$RANDOM@notelikeus.test"
password="$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
created="$(curl -sS -X POST "$API_URL/auth/v1/admin/users" -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\",\"email_confirm\":true}")"
uid="$(printf '%s' "$created" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("id",""))')"
[[ -n "$uid" ]] || { echo "FAIL: could not create synthetic user: $created"; exit 1; }
token="$(curl -sS -X POST "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\"}" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("access_token",""))')"
[[ -n "$token" ]] || { echo "FAIL: could not sign in synthetic user"; exit 1; }
echo "synthetic owner: $uid"

user_headers=(-H "apikey: $ANON_KEY" -H "Authorization: Bearer $token" -H 'Content-Type: application/json')
admin_headers=(-H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" -H 'Content-Type: application/json')

cleanup() {
  rm -f "${img_file:-}"
  psql_db >/dev/null 2>&1 <<SQL
begin;
select notelikeus_internal.begin_sync_mutation();
select public.present_wipe_generation(coalesce((select wipe_generation from public.account_sync_state where owner_id = '${uid}'), 0));
delete from public.note_attachments where owner_id = '${uid}';
delete from public.notes where owner_id = '${uid}';
delete from public.note_tombstones where owner_id = '${uid}';
delete from public.sync_meta where owner_id = '${uid}';
delete from public.account_sync_state where owner_id = '${uid}';
delete from auth.users where id = '${uid}';
commit;
SQL
}
trap cleanup EXIT

# Seed a note through the real RPC.
seed="$(curl -sS -X POST "$API_URL/rest/v1/rpc/apply_note_change" "${user_headers[@]}" -d "{\"p_note_id\":\"1\",\"p_local_id\":1,\"p_base_revision\":null,\"p_title\":\"DB-02 abuse note\",\"p_content\":\"body\",\"p_client_timestamp\":100,\"p_color\":1,\"p_is_pinned\":false,\"p_is_archived\":false,\"p_is_trashed\":false,\"p_position\":0,\"p_reminder_timestamp\":null,\"p_labels\":[],\"p_checklist\":[]}")"
check "seed note applied" "applied" "$(printf '%s' "$seed" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("status",""))')"
key="owners/${uid}/notes/1/att-1"
png_b64="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
img_file="$(mktemp /mnt/dev-data/archive/notelikeus-p4bt/abuse-XXXXXX.png)"
printf '%s' "$png_b64" | base64 -d > "$img_file"
bytes="$(wc -c < "$img_file" | tr -d ' ')"
echo "object key: $key (real bytes: $bytes)"

# 1) Direct 7-arg finalize RPC as the owner, under-reporting the size. Must be refused by privilege.
code="$(curl -sS -o /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-direct7.out -w '%{http_code}' -X POST "$API_URL/rest/v1/rpc/finalize_note_attachment_put" "${user_headers[@]}" -d "{\"p_note_id\":\"1\",\"p_attachment_id\":\"att-1\",\"p_object_key\":\"$key\",\"p_mime_type\":\"image/png\",\"p_size_bytes\":1,\"p_provisional\":false,\"p_attachment_type\":\"image\"}")"
echo "7-arg direct RPC as authenticated: HTTP $code body $(head -c 220 /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-direct7.out)"
check_denied "old 7-arg finalize RPC refused for authenticated owner" "$code"
check "no attachment row was created by the direct RPC" "0" "$(psql_db -c "select count(*) from public.note_attachments where owner_id='${uid}'")"

# 2) Direct 6-arg finalize RPC as the owner. Must also be refused.
code="$(curl -sS -o /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-direct6.out -w '%{http_code}' -X POST "$API_URL/rest/v1/rpc/finalize_note_attachment_put" "${user_headers[@]}" -d "{\"p_note_id\":\"1\",\"p_attachment_id\":\"att-2\",\"p_object_key\":\"owners/${uid}/notes/1/att-2\",\"p_mime_type\":\"image/png\",\"p_size_bytes\":1,\"p_attachment_type\":\"image\"}")"
echo "6-arg direct RPC as authenticated: HTTP $code body $(head -c 220 /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-direct6.out)"
check_denied "old 6-arg finalize RPC refused for authenticated owner" "$code"
check "no attachment row was created by the 6-arg RPC" "0" "$(psql_db -c "select count(*) from public.note_attachments where owner_id='${uid}'")"

# 3) Worker-only trusted RPC as the owner. Must be refused.
code="$(curl -sS -o /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-worker-rpc.out -w '%{http_code}' -X POST "$API_URL/rest/v1/rpc/finalize_note_attachment_put_worker" "${user_headers[@]}" -d "{\"p_owner_id\":\"$uid\",\"p_note_id\":\"1\",\"p_attachment_id\":\"att-3\",\"p_object_key\":\"owners/${uid}/notes/1/att-3\",\"p_mime_type\":\"image/png\",\"p_size_bytes\":1,\"p_provisional\":false,\"p_attachment_type\":\"image\"}")"
echo "worker finalize RPC as authenticated: HTTP $code body $(head -c 220 /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-worker-rpc.out)"
check_denied "worker-only finalize RPC refused for authenticated owner" "$code"

# 4) Worker-only trusted RPC with the anon key only. Must be refused.
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$API_URL/rest/v1/rpc/finalize_note_attachment_put_worker" -H "apikey: $ANON_KEY" -H 'Content-Type: application/json' -d "{\"p_owner_id\":\"$uid\",\"p_note_id\":\"1\",\"p_attachment_id\":\"att-4\",\"p_object_key\":\"owners/${uid}/notes/1/att-4\",\"p_mime_type\":\"image/png\",\"p_size_bytes\":1,\"p_provisional\":false,\"p_attachment_type\":\"image\"}")"
check_denied "worker-only finalize RPC refused for anon" "$code"

# 5) The real Worker path: upload the PNG; DB must record the real byte count and MIME.
sha="$(printf '%s' "$png_b64" | base64 -d | sha256sum | cut -d' ' -f1)"
up="$(curl -sS -o /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-worker-put.out -w '%{http_code}' -X PUT "$worker_url/v2/attachments/1/att-5" -H "Authorization: Bearer $token" -H 'Content-Type: image/png' -H "X-Content-SHA256: $sha" --data-binary "@$img_file")"
echo "worker PUT: HTTP $up body $(head -c 200 /mnt/dev-data/archive/notelikeus-p4bt/evidence/abuse-db02-worker-put.out)"
check "Worker upload accepted" "200" "$up"
# Commit the note referencing the provisional attachment so the row is visible live.
curl -sS -o /dev/null -X POST "$API_URL/rest/v1/rpc/apply_note_change" "${user_headers[@]}" -d "{\"p_note_id\":\"1\",\"p_local_id\":1,\"p_base_revision\":1,\"p_title\":\"DB-02 abuse note\",\"p_content\":\"body\",\"p_client_timestamp\":100,\"p_color\":1,\"p_is_pinned\":false,\"p_is_archived\":false,\"p_is_trashed\":false,\"p_position\":0,\"p_reminder_timestamp\":null,\"p_labels\":[],\"p_checklist\":[],\"p_attachment_ids\":[\"att-5\"],\"p_wipe_generation\":0}"
row="$(psql_db -c "select coalesce(string_agg(size_bytes::text || '|' || mime_type, ','), 'none') from public.note_attachments where owner_id='${uid}' and attachment_id='att-5'")"
echo "DB row for att-5 (size_bytes|mime_type): $row"
check "DB recorded the real uploaded size and MIME (size matches body bytes)" "${bytes}|image/png" "$row"

echo "DB-02 abuse: ${failures} failure(s)"
exit "$failures"
