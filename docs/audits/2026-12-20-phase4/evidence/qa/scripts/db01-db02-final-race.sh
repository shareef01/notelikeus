#!/usr/bin/env bash
# Final DB-01 two-session race against the updated schema (DB-02 aware).
#
# On a database with `finalize_note_attachment_put_worker` (DB-02), the finalize side runs through
# that trusted Worker entry point as the migration/test owner (`postgres`), with the explicit owner
# id — exactly the code path the upgraded Worker calls. On an older database it falls back to the
# authenticated 7-arg RPC (the baseline run).
#
#   reverse: apply_note_delete holds its transaction open; finalize starts during it.
#            Expect: finalize blocks on `note_sync_write`, then refuses "note is tombstoned".
#            Control removes the note_sync_write lock from the deployed core/function; then finalize
#            commits a live row while the delete is still open -> live attachment on a tombstone.
#   forward: finalize holds its transaction open; apply_note_delete starts during it.
#            Expect: delete blocks, then soft-deletes the committed row in the same transaction.
#
# Env: NOTELIKEUS_DB_CONTAINER (default supabase_db_notelikeus-p4qa)
#      DB01_CONTROL=1 to run the negative control first.
set -uo pipefail
container="${NOTELIKEUS_DB_CONTAINER:-supabase_db_notelikeus-p4qa}"
control="${DB01_CONTROL:-}"

psql_db() { docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
failures=0
check() {
  if [[ "$2" == "$3" ]]; then echo "ok: $1 ($3)"; else echo "FAIL: $1 (expected '$2', got '$3')"; failures=$((failures + 1)); fi
}

uid="$(psql_db -c "select gen_random_uuid()")"
email="db01-race-${uid}@notelikeus.test"
claims="{\"sub\":\"${uid}\",\"role\":\"authenticated\"}"
as_user="set local role authenticated; select set_config('request.jwt.claims', '${claims}', true);"

obj_key() { psql_db -c "select public.expected_attachment_object_key('${uid}'::uuid, '$1', '$2')"; }

has_worker="$(psql_db -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker'")"
if [[ "$has_worker" == "1" ]]; then
  echo "schema: DB-02 trusted finalize present (finalize via finalize_note_attachment_put_worker as postgres)"
  mode="worker"
  fin_setup=""
  control_target="notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)"
  fin_stmt() { # fin_stmt <note_id> <attachment_id>
    local key; key="$(obj_key "$1" "$2")"
    printf "select 'finalize|' || (public.finalize_note_attachment_put_worker('%s'::uuid, '%s', '%s', '%s', 'image/png', 10::bigint, false, 'image'))::text;" \
      "$uid" "$1" "$2" "$key"
  }
else
  echo "schema: legacy (no worker RPC); finalize via authenticated 7-arg RPC"
  mode="legacy"
  fin_setup="${as_user}"
  control_target="public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)"
  fin_stmt() {
    local key; key="$(obj_key "$1" "$2")"
    printf "select 'finalize|' || (public.finalize_note_attachment_put('%s', '%s', '%s', 'image/png', 10::bigint, false, 'image'))::text;" \
      "$1" "$2" "$key"
  }
fi

create_note() { # create_note <note_id> -> revision
  psql_db <<SQL | grep '^rev|' | cut -d'|' -f2
begin;
${as_user}
select 'rev|' || (public.apply_note_change(
  '$1', $1::bigint, null::bigint, 'DB-01 race', 'body', 100::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb, null::jsonb,
  (public.get_sync_generation()->>'wipe_generation')::bigint)->>'revision');
commit;
SQL
}

seed_note_direct() { # seed_note_direct <note_id> <local_id>
  psql_db >/dev/null <<SQL
begin;
select notelikeus_internal.begin_sync_mutation();
insert into public.notes (note_id, local_id, owner_id, client_timestamp, color)
values ('$1', $2::bigint, '${uid}', 100::bigint, 0);
select notelikeus_internal.end_sync_mutation();
commit;
SQL
}

cleanup() {
  if [[ -n "${orig_def_file:-}" && -f "$orig_def_file" ]]; then
    psql_db < "$orig_def_file" >/dev/null 2>&1 || true
  fi
  psql_db >/dev/null 2>&1 <<SQL
begin;
select notelikeus_internal.begin_sync_mutation();
select public.present_wipe_generation(
  coalesce((select wipe_generation from public.account_sync_state where owner_id = '${uid}'), 0));
delete from public.note_attachments where owner_id = '${uid}';
delete from public.notes where owner_id = '${uid}';
delete from public.note_tombstones where owner_id = '${uid}';
delete from public.sync_meta where owner_id = '${uid}';
delete from public.account_sync_state where owner_id = '${uid}';
delete from auth.users where id = '${uid}';
commit;
SQL
  rm -rf "${workdir:-}"
}
workdir="$(mktemp -d)"
trap cleanup EXIT

psql_db >/dev/null -c "insert into auth.users (id, email, aud, role) values ('${uid}', '${email}', 'authenticated', 'authenticated')"

now_ms() { date +%s%3N; }
row_counts() {
  psql_db -c "select
    (select count(*) from public.notes where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_tombstones where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_attachments where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_attachments where owner_id='${uid}' and note_id='$1' and deleted_at is null)"
}
row_meta() {
  psql_db -c "select coalesce(string_agg(size_bytes::text || '|' || mime_type || '|' || (deleted_at is not null)::text, ','), 'none') from public.note_attachments where owner_id='${uid}' and note_id='$1'"
}

forward() {
  local note_id="$1" att_id="$2" rev del_out start end waited s1_out
  rev="$(create_note "$note_id")"
  if [[ -z "$rev" ]]; then echo "FAIL: forward could not seed note $note_id"; failures=$((failures + 1)); return; fi
  psql_db >"$workdir/fwd-s1.log" 2>&1 <<SQL &
begin;
${fin_setup}
$(fin_stmt "$note_id" "$att_id")
select pg_sleep(3);
commit;
SQL
  local s1=$!
  sleep 1
  start="$(now_ms)"
  del_out="$(psql_db 2>&1 <<SQL
begin;
${as_user}
select 'delete|' || (public.apply_note_delete('${note_id}', ${rev}::bigint))::text;
commit;
SQL
)"
  end="$(now_ms)"
  waited=$((end - start))
  wait "$s1"
  s1_out="$(cat "$workdir/fwd-s1.log")"
  if ! grep -q '^finalize|' <<<"$s1_out"; then echo "FAIL: forward session 1 finalize did not succeed: $s1_out"; failures=$((failures + 1)); return; fi
  if ! grep -q 'delete|' <<<"$del_out" || ! grep -q '"status": *"applied"' <<<"$del_out"; then echo "FAIL: forward delete did not apply: $del_out"; failures=$((failures + 1)); return; fi
  echo "forward: delete waited ${waited} ms for the in-flight finalize"
  if (( waited >= 1500 )); then echo "ok: forward delete blocked behind the finalize for the note write lock (${waited} ms)"; else echo "FAIL: forward delete did not block behind finalize ($waited ms)"; failures=$((failures + 1)); fi
  check "forward: notes=0 tombstone=1 attachments=1 and 0 live after both commit" "0|1|1|0" "$(row_counts "$note_id")"
  check "forward: attachment row carries the finalize metadata and is soft-deleted (10|image/png|true)" "10|image/png|true" "$(row_meta "$note_id")"
}

reverse() {
  local note_id="$1" att_id="$2" rev out start end waited
  rev="$(create_note "$note_id")"
  if [[ -z "$rev" ]]; then echo "FAIL: reverse could not seed note $note_id"; failures=$((failures + 1)); return; fi
  psql_db >"$workdir/rev-s1.log" 2>&1 <<SQL &
begin;
${as_user}
select 'delete|' || (public.apply_note_delete('${note_id}', ${rev}::bigint))::text;
select pg_sleep(3);
commit;
SQL
  local s1=$!
  sleep 1
  start="$(now_ms)"
  out="$(psql_db 2>&1 <<SQL
begin;
${fin_setup}
$(fin_stmt "$note_id" "$att_id")
commit;
SQL
)"
  end="$(now_ms)"
  waited=$((end - start))
  wait "$s1"
  echo "reverse: finalize returned after ${waited} ms: $(tr '\n' ' ' <<<"$out" | cut -c1-220)"
  if grep -q 'note is tombstoned' <<<"$out"; then
    if (( waited >= 1500 )); then echo "ok: reverse finalize blocked on the delete's lock and then refused (note is tombstoned, ${waited} ms)"; else echo "FAIL: finalize refused but did not appear to wait ($waited ms)"; failures=$((failures + 1)); fi
    check "reverse: notes=0 tombstone=1 attachments=0 (no live row on a tombstoned note)" "0|1|0|0" "$(row_counts "$note_id")"
  else
    echo "FAIL: reverse finalize was not refused with 'note is tombstoned'"
    failures=$((failures + 1))
    check "reverse: expected no attachment rows, got notes|tombstone|all|live" "0|1|0|0" "$(row_counts "$note_id")"
  fi
}

run_control() {
  local note_id="92" att_id="att-control"
  local orig="$workdir/fn.orig.sql" broken="$workdir/fn.broken.sql"
  orig_def_file="$orig"
  psql_db -c "select pg_get_functiondef('${control_target}'::regprocedure)" > "$orig"
  printf ';\n' >> "$orig"
  if ! grep -q 'note_sync_write:' "$orig"; then echo "FAIL: control target ${control_target} has no note_sync_write lock"; failures=$((failures + 1)); orig_def_file=""; return; fi
  grep -v 'note_sync_write:' "$orig" > "$broken"
  psql_db < "$broken" >/dev/null || { echo "FAIL: control could not replace ${control_target}"; failures=$((failures + 1)); orig_def_file=""; return; }
  seed_note_direct "$note_id" 92
  local rev; rev="$(psql_db -c "select revision from public.notes where owner_id='${uid}' and note_id='${note_id}'")"
  psql_db >"$workdir/ctrl-s1.log" 2>&1 <<SQL &
begin;
${as_user}
select 'delete|' || (public.apply_note_delete('${note_id}', ${rev}::bigint))::text;
select pg_sleep(3);
commit;
SQL
  local s1=$!
  sleep 1
  local out; out="$(psql_db 2>&1 <<SQL
begin;
${fin_setup}
$(fin_stmt "$note_id" "$att_id")
commit;
SQL
)"
  wait "$s1"
  local counts; counts="$(row_counts "$note_id")"
  echo "control (no note write lock): finalize output: $(tr '\n' ' ' <<<"$out" | cut -c1-180)"
  if grep -q '^finalize|' <<<"$out"; then
    if [[ "$counts" == "0|1|1|1" ]]; then echo "ok: negative control reproduced the bug (live attachment on a tombstoned note: notes|tombstone|all|live = $counts)"; else echo "NOTE: control finalize succeeded but counts were $counts (expected 0|1|1|1)"; fi
  else
    echo "FAIL: negative control finalize was refused; the test would not have caught the bug"; failures=$((failures + 1))
  fi
  psql_db < "$orig" >/dev/null && echo "control: restored ${control_target}"
  orig_def_file=""
}

if [[ -n "$control" ]]; then run_control; fi
forward 90 att-forward
reverse 91 att-reverse

echo "DB-01/DB-02 race (${mode}): ${failures} failure(s)"
exit "$failures"
