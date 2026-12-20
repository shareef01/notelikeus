#!/usr/bin/env bash
# DB-01 two-session race, fresh disposable Supabase Postgres (NOT the owner's DB).
#
#   container = supabase_db_notelikeus-qa2 (isolated project id/volume)
#   reverse: apply_note_delete holds its transaction open; finalize starts during it.
#            With the fix finalize waits on `note_sync_write` and then refuses ("note is tombstoned").
#            Control: remove the note_sync_write lock from finalize -> finalize commits a live row
#            while delete is still open; both commit -> live attachment on tombstoned note (the bug).
#   forward: finalize holds its transaction open; apply_note_delete starts during it.
#            With the fix delete waits and then soft-deletes the committed row in the same tx.
#
# Env: NOTELIKEUS_DB_CONTAINER (default supabase_db_notelikeus-qa2)
#      DB01_CONTROL=1 to run the negative control first.
set -uo pipefail
container="${NOTELIKEUS_DB_CONTAINER:-supabase_db_notelikeus-p4qa}"
control="${DB01_CONTROL:-}"

psql_db() { docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
failures=0
check() { # check <description> <expected> <actual>
  if [[ "$2" == "$3" ]]; then echo "ok: $1 ($3)"; else echo "FAIL: $1 (expected '$2', got '$3')"; failures=$((failures + 1)); fi
}

uid="$(psql_db -c "select gen_random_uuid()")"
email="db01-race-${uid}@notelikeus.test"
claims="{\"sub\":\"${uid}\",\"role\":\"authenticated\"}"
as_user="set local role authenticated; select set_config('request.jwt.claims', '${claims}', true);"
note_text="begin_sync_mutation"
guard_note="direct inserts need the mutation guard"

# Object key for a note/attachment in this owner's namespace.
obj_key() { psql_db -c "select public.expected_attachment_object_key('${uid}'::uuid, '$1', '$2')"; }

# Creates a note through the real RPC and prints its revision.
create_note() { # create_note <note_id>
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

# Creates a note row directly under the guard (for the control run, where the RPC would take the lock).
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

finalize_call() { # finalize_call <note_id> <attachment_id> <provisional: true|false>
  local key; key="$(obj_key "$1" "$2")"
  cat <<SQL
select 'finalize|' || public.finalize_note_attachment_put(
  '$1', '$2', '${key}', 'image/png', 10::bigint, $3, 'image');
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

row_counts() { # row_counts <note_id>
  psql_db -c "select
    (select count(*) from public.notes where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_tombstones where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_attachments where owner_id='${uid}' and note_id='$1') || '|' ||
    (select count(*) from public.note_attachments where owner_id='${uid}' and note_id='$1' and deleted_at is null)"
}

# --- forward test: finalize first, delete second ------------------------------------------------
forward() { # forward <note_id> <attachment_id>
  local note_id="$1" att_id="$2" rev key out del_out start end waited
  rev="$(create_note "$note_id")"
  if [[ -z "$rev" ]]; then echo "FAIL: forward could not seed note $note_id"; failures=$((failures + 1)); return; fi
  key="$(obj_key "$note_id" "$att_id")"
  # Session 1: finalize, then hold the transaction open so it keeps the note write lock.
  psql_db >"$workdir/fwd-s1.log" 2>&1 <<SQL &
begin;
${as_user}
select 'finalize|' || (public.finalize_note_attachment_put(
  '${note_id}', '${att_id}', '${key}', 'image/png', 10::bigint, false, 'image'))::text;
select pg_sleep(3);
commit;
SQL
  local s1=$!
  sleep 1
  # Session 2: delete while session 1 still holds the lock.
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
  local s1_out; s1_out="$(cat "$workdir/fwd-s1.log")"
  if ! grep -q '^finalize|' <<<"$s1_out"; then
    echo "FAIL: forward session 1 finalize did not succeed: $s1_out"; failures=$((failures + 1)); return
  fi
  if ! grep -q 'delete|' <<<"$del_out" || ! grep -q '"status": *"applied"\|"status":"applied"' <<<"$del_out"; then
    echo "FAIL: forward delete did not apply: $del_out"; failures=$((failures + 1)); return
  fi
  echo "forward: delete waited ${waited} ms for the in-flight finalize"
  if (( waited >= 1500 )); then echo "ok: forward delete blocked behind the finalize for the note write lock (${waited} ms)"; else echo "FAIL: forward delete did not block behind finalize ($waited ms)"; failures=$((failures + 1)); fi
  local counts; counts="$(row_counts "$note_id")"
  check "forward: notes=0 tombstone=1 attachments=1 and 0 live after both commit" "0|1|1|0" "$counts"
}

# --- reverse test: delete first, finalize during it --------------------------------------------
reverse() { # reverse <note_id> <attachment_id>
  local note_id="$1" att_id="$2" rev key out start end waited
  rev="$(create_note "$note_id")"
  if [[ -z "$rev" ]]; then echo "FAIL: reverse could not seed note $note_id"; failures=$((failures + 1)); return; fi
  key="$(obj_key "$note_id" "$att_id")"
  # Session 1: delete, then hold its transaction open.
  psql_db >"$workdir/rev-s1.log" 2>&1 <<SQL &
begin;
${as_user}
select 'delete|' || (public.apply_note_delete('${note_id}', ${rev}::bigint))::text;
select pg_sleep(3);
commit;
SQL
  local s1=$!
  sleep 1
  # Session 2: finalize while the delete is still uncommitted.
  start="$(now_ms)"
  out="$(psql_db 2>&1 <<SQL
begin;
${as_user}
select 'finalize|' || (public.finalize_note_attachment_put(
  '${note_id}', '${att_id}', '${key}', 'image/png', 10::bigint, false, 'image'))::text;
commit;
SQL
)"
  end="$(now_ms)"
  waited=$((end - start))
  wait "$s1"
  echo "reverse: finalize returned after ${waited} ms: $(tr '\n' ' ' <<<"$out" | cut -c1-240)"
  local counts; counts="$(row_counts "$note_id")"
  if grep -q 'note is tombstoned' <<<"$out"; then
    if (( waited >= 1500 )); then echo "ok: reverse finalize blocked on the delete's lock and then refused (note is tombstoned, ${waited} ms)"; else echo "FAIL: finalize refused but did not appear to wait ($waited ms)"; failures=$((failures + 1)); fi
    check "reverse: notes=0 tombstone=1 attachments=0 (no live row on a tombstoned note)" "0|1|0|0" "$counts"
  else
    echo "FAIL: reverse finalize was not refused with 'note is tombstoned'"
    failures=$((failures + 1))
    check "reverse: expected no attachment rows, got counts notes|tombstone|all|live" "0|1|0|0" "$counts"
  fi
}

# --- negative control: remove the note write lock from finalize --------------------------------
run_control() {
  local note_id="92" att_id="att-control"
  local fwd_orig="$workdir/finalize.orig.sql" fwd_broken="$workdir/finalize.broken.sql"
  orig_def_file="$fwd_orig"
  psql_db -c "select pg_get_functiondef('public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)'::regprocedure)" > "$fwd_orig"
  printf ';\n' >> "$fwd_orig"
  grep -v "note_sync_write:" "$fwd_orig" > "$fwd_broken"
  if ! grep -q 'note_sync_write:' "$fwd_orig"; then
    echo "FAIL: control could not find the note_sync_write lock in the deployed function"; failures=$((failures + 1)); return
  fi
  if grep -q 'note_sync_write:' "$fwd_broken"; then
    echo "FAIL: control failed to strip the lock"; failures=$((failures + 1)); return
  fi
  psql_db < "$fwd_broken" >/dev/null || { echo "FAIL: control could not replace finalize"; failures=$((failures + 1)); return; }
  # Seed a note without taking the lock (direct insert under the guard).
  seed_note_direct "$note_id" 92
  local rev; rev="$(psql_db -c "select revision from public.notes where owner_id='${uid}' and note_id='${note_id}'")"
  local key; key="$(obj_key "$note_id" "$att_id")"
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
${as_user}
select 'finalize|' || (public.finalize_note_attachment_put(
  '${note_id}', '${att_id}', '${key}', 'image/png', 10::bigint, false, 'image'))::text;
commit;
SQL
)"
  wait "$s1"
  local counts; counts="$(row_counts "$note_id")"
  echo "control (no note write lock): finalize output: $(tr '\n' ' ' <<<"$out" | cut -c1-200)"
  if grep -q '^finalize|' <<<"$out"; then
    if [[ "$counts" == "0|1|1|1" ]]; then
      echo "ok: negative control reproduced the bug (finalize committed a live attachment on a tombstoned note: notes|tombstone|all|live = $counts)"
    else
      echo "NOTE: control finalize succeeded but counts were $counts (expected 0|1|1|1)"
    fi
  else
    echo "FAIL: negative control finalize was refused; the test would not have caught the bug"; failures=$((failures + 1))
  fi
  # Restore the real function.
  psql_db < "$fwd_orig" >/dev/null && echo "control: restored the deployed finalize function"
  orig_def_file=""
}

if [[ -n "$control" ]]; then
  run_control
fi
forward 90 att-forward
reverse 91 att-reverse

echo "DB-01 race: ${failures} failure(s)"
exit "$failures"
