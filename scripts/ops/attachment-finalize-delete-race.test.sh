#!/usr/bin/env bash
# DB-01/DB-03, with two real connections: an attachment finalization racing a note deletion, and two
# concurrent finalizations racing for the last 10 MB of the attachment quota.
#
# pgTAP runs in one session and can only pin the advisory locks; this script drives two live
# transactions against the local database. Both finalizations go through
# `finalize_note_attachment_put_worker` as `service_role`, the path the Worker uses, and the note
# delete goes through `apply_note_delete` as the authenticated owner.
#
# Run against a local stack only (`npx supabase start`, then `npx supabase db reset`):
#   bash scripts/ops/attachment-finalize-delete-race.test.sh
#
# It creates two throwaway auth users and removes them and their rows again at the end. Every
# database call is bounded by a timeout, and the script fails fast if the sessions do not reach the
# expected barrier.
#
# Negative controls:
#   ATTACHMENT_RACE_CONTROL=note-lock     removes the DB-01 `note_sync_write` lock from the trusted
#                                         finalize body. The note-delete scenario must then leave a
#                                         live attachment row on a tombstoned note and fail its checks.
#   ATTACHMENT_RACE_CONTROL=finalize-locks removes both per-owner finalize locks. The quota scenario
#                                         must then let both 10 MB finalizations commit over quota.
# Each control patches the core function for the run, restores it in the cleanup trap, and exits 0
# only when the scenario caught the broken function.
set -uo pipefail

container="${NOTELIKEUS_DB_CONTAINER:-supabase_db_notelikeus}"
control="${ATTACHMENT_RACE_CONTROL:-}"

psql_db() {
  timeout 25s docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"
}

uid_delete="$(psql_db -c "select gen_random_uuid()")"
uid_quota="$(psql_db -c "select gen_random_uuid()")"
email_delete="attachment-delete-race-${uid_delete}@notelikeus.test"
email_quota="attachment-quota-race-${uid_quota}@notelikeus.test"
claims_delete="{\"sub\":\"${uid_delete}\",\"role\":\"authenticated\"}"
claims_quota="{\"sub\":\"${uid_quota}\",\"role\":\"authenticated\"}"
as_user_delete="set local role authenticated; select set_config('request.jwt.claims', '${claims_delete}', true);"
as_user_quota="set local role authenticated; select set_config('request.jwt.claims', '${claims_quota}', true);"
as_worker="set local role service_role; select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true);"
workdir="$(mktemp -d)"
original_def=""
failures=0

core="notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)"

cleanup() {
  if [[ -n "$original_def" ]]; then
    printf '%s;\n' "$original_def" | psql_db >/dev/null 2>&1 && echo "control: restored ${core}"
  fi
  psql_db >/dev/null 2>&1 <<SQL
begin;
select notelikeus_internal.begin_sync_mutation();
select public.present_wipe_generation(
  coalesce((select wipe_generation from public.account_sync_state where owner_id = '${uid_delete}'), 0));
select public.present_wipe_generation(
  coalesce((select wipe_generation from public.account_sync_state where owner_id = '${uid_quota}'), 0));
delete from public.note_attachments where owner_id in ('${uid_delete}', '${uid_quota}');
delete from public.notes where owner_id in ('${uid_delete}', '${uid_quota}');
delete from public.note_tombstones where owner_id in ('${uid_delete}', '${uid_quota}');
delete from public.sync_meta where owner_id in ('${uid_delete}', '${uid_quota}');
delete from public.account_sync_state where owner_id in ('${uid_delete}', '${uid_quota}');
delete from public.account_note_usage where owner_id in ('${uid_delete}', '${uid_quota}');
delete from auth.users where id in ('${uid_delete}', '${uid_quota}');
commit;
SQL
  rm -rf "$workdir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ -z "$(psql_db -c "select to_regprocedure('${core}') is not null")" ]] \
   || [[ "$(psql_db -c "select to_regprocedure('${core}') is not null")" != "t" ]]; then
  echo "FAIL: ${core} is missing; run the migrations first (npx supabase db reset)"
  exit 1
fi

case "$control" in
  ''|note-lock|finalize-locks) ;;
  *) echo "FAIL: unknown ATTACHMENT_RACE_CONTROL '${control}'"; exit 1 ;;
esac

echo "# starting two disposable attachment race users"
psql_db >/dev/null -c "insert into auth.users (id, email, aud, role) values ('${uid_delete}', '${email_delete}', 'authenticated', 'authenticated')"
psql_db >/dev/null -c "insert into auth.users (id, email, aud, role) values ('${uid_quota}', '${email_quota}', 'authenticated', 'authenticated')"

if [[ -n "$control" ]]; then
  original_def="$(psql_db -c "select pg_get_functiondef('${core}'::regprocedure)")"
  psql_db >/dev/null -v mode="$control" <<'SQL'
select set_config('race.mode', :'mode', false);
do $ctl$
declare
  d text := pg_get_functiondef(
    'notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)'::regprocedure
  );
  p text;
begin
  if current_setting('race.mode') = 'note-lock' then
    p := replace(d, 'PERFORM pg_advisory_xact_lock(hashtextextended(''note_sync_write:'' || v_owner::text, 0));', '');
    if p = d then raise exception 'control: note write lock line not found'; end if;
  else
    p := replace(d, 'PERFORM pg_advisory_xact_lock(hashtextextended(''note_sync_write:'' || v_owner::text, 0));', '');
    if p = d then raise exception 'control: note write lock line not found'; end if;
    d := p;
    p := replace(d, 'PERFORM pg_advisory_xact_lock(hashtextextended(''note_attachment_quota:'' || v_owner::text, 0));', '');
    if p = d then raise exception 'control: quota lock line not found'; end if;
  end if;
  execute p;
end
$ctl$;
SQL
  [[ $? -eq 0 ]] || { echo "FAIL: could not apply control '${control}'"; exit 1; }
  echo "control: ${control} removed from ${core}"
fi

check() {
  if eval "$2"; then
    echo "ok: $1"
  else
    echo "FAIL: $1"
    failures=$((failures + 1))
  fi
}

wait_for_sleep() {
  local app="$1" holder="0"
  for _ in $(seq 1 100); do
    holder="$(psql_db -c "select count(*) from pg_stat_activity
      where application_name = '${app}' and wait_event = 'PgSleep'")"
    [[ "$holder" == "1" ]] && break
    kill -0 "$2" 2>/dev/null || break
    sleep 0.1
  done
  [[ "$holder" == "1" ]]
}

# =============================================================================
# Scenario 1: apply_note_delete racing a finalization (DB-01)
# =============================================================================
echo "# scenario 1: finalize racing apply_note_delete"
base_rev="$(psql_db <<SQL | tail -1
begin;
${as_user_delete}
select public.apply_note_change(
  '77', 77::bigint, null::bigint, 'Doomed', 'body', 100::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb)->>'revision';
commit;
SQL
)"
if [[ -z "$base_rev" ]]; then
  echo "FAIL: could not create the note for scenario 1"
  exit 1
fi

delete_app="attachment-delete-race-a-${uid_delete}"
psql_db >"$workdir/delete-a.out" 2>&1 <<SQL &
begin;
${as_user_delete}
set application_name = '${delete_app}';
select public.apply_note_delete('77', ${base_rev}::bigint);
select pg_sleep(3);
commit;
SQL
delete_session=$!

if ! wait_for_sleep "$delete_app" "$delete_session"; then
  echo "FAIL: the delete session never reached its open transaction"
  kill "$delete_session" 2>/dev/null || true
  exit 1
fi

started=$(date +%s%N)
psql_db >"$workdir/delete-b.out" 2>&1 <<SQL
begin;
${as_user_delete}
select public.claim_note_attachment_content('77', 'race1', repeat('a', 64));
${as_worker}
select public.finalize_note_attachment_put_worker(
  '${uid_delete}', '77', 'race1',
  'owners/${uid_delete}/notes/77/race1', 'image/png', 10::bigint, false, 'image');
commit;
SQL
delete_b_exit=$?
delete_waited_ms=$(( ($(date +%s%N) - started) / 1000000 ))
wait "$delete_session"
delete_a_exit=$?

IFS='|' read -r delete_notes delete_tombstones delete_live delete_all delete_claims < <(psql_db -c "
select
  (select count(*) from public.notes where owner_id = '${uid_delete}'),
  (select count(*) from public.note_tombstones where owner_id = '${uid_delete}'),
  (select count(*) from public.note_attachments where owner_id = '${uid_delete}' and deleted_at is null),
  (select count(*) from public.note_attachments where owner_id = '${uid_delete}'),
  (select count(*) from public.note_attachment_content_claims where owner_id = '${uid_delete}');
")

check "both sessions exited (A exit ${delete_a_exit}, B exit ${delete_b_exit})" \
  '(( delete_a_exit == 0 && delete_b_exit != 0 ))'
check "the delete committed a tombstone (notes=${delete_notes}, tombstones=${delete_tombstones})" \
  '[[ "$delete_notes" == "0" && "$delete_tombstones" == "1" ]]'
check "the finalizer was refused by the tombstone (waited ${delete_waited_ms} ms)" \
  'grep -q "note is tombstoned" "$workdir/delete-b.out"'
check "no attachment row survived the race (all=${delete_all}, live=${delete_live})" \
  '[[ "$delete_all" == "0" && "$delete_live" == "0" ]]'
check "the refused transaction also rolled back its content claim (claims=${delete_claims})" \
  '[[ "$delete_claims" == "0" ]]'

# =============================================================================
# Scenario 2: two 10 MB finalizations for the last 10 MB of the 200 MB quota
# =============================================================================
echo "# scenario 2: concurrent finalizations for the last 10 MB of quota"
psql_db >/dev/null <<SQL
begin;
${as_user_quota}
select public.apply_note_change(
  '88', 88::bigint, null::bigint, 'Fills', 'body', 100::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change(
  '89', 89::bigint, null::bigint, 'Race', 'body', 100::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb);
commit;
SQL
psql_db >/dev/null <<SQL
begin;
${as_worker}
select count(public.finalize_note_attachment_put_worker(
  '${uid_quota}', '88', 'fill' || i,
  'owners/${uid_quota}/notes/88/fill' || i, 'image/png', 10485760::bigint, false, 'image'
)) from generate_series(1, 19) as i;
commit;
SQL
prefill_bytes="$(psql_db -c "select notelikeus_internal.attachment_stored_bytes('${uid_quota}', '')")"
if [[ "$prefill_bytes" != "199229440" ]]; then
  echo "FAIL: quota prefill is ${prefill_bytes}, expected 199229440"
  exit 1
fi

quota_app="attachment-quota-race-a-${uid_quota}"
psql_db >"$workdir/quota-a.out" 2>&1 <<SQL &
begin;
${as_worker}
set application_name = '${quota_app}';
select public.finalize_note_attachment_put_worker(
  '${uid_quota}', '89', 'q-a',
  'owners/${uid_quota}/notes/89/q-a', 'image/png', 10485760::bigint, false, 'image');
select pg_sleep(3);
commit;
SQL
quota_session=$!

if ! wait_for_sleep "$quota_app" "$quota_session"; then
  echo "FAIL: the first quota finalization never reached its open transaction"
  kill "$quota_session" 2>/dev/null || true
  exit 1
fi

quota_started=$(date +%s%N)
psql_db >"$workdir/quota-b.out" 2>&1 <<SQL
begin;
${as_worker}
select public.finalize_note_attachment_put_worker(
  '${uid_quota}', '89', 'q-b',
  'owners/${uid_quota}/notes/89/q-b', 'image/png', 10485760::bigint, false, 'image');
commit;
SQL
quota_b_exit=$?
quota_waited_ms=$(( ($(date +%s%N) - quota_started) / 1000000 ))
wait "$quota_session"
quota_a_exit=$?

IFS='|' read -r quota_bytes quota_rows quota_qb < <(psql_db -c "
select
  notelikeus_internal.attachment_stored_bytes('${uid_quota}', ''),
  (select count(*) from public.note_attachments where owner_id = '${uid_quota}'),
  (select count(*) from public.note_attachments where owner_id = '${uid_quota}' and attachment_id = 'q-b');
")

check "both sessions exited (A exit ${quota_a_exit}, B exit ${quota_b_exit})" \
  '(( quota_a_exit == 0 && quota_b_exit != 0 ))'
check "the second finalization waited for the first and was refused over quota (waited ${quota_waited_ms} ms)" \
  'grep -q "user attachment quota exceeded" "$workdir/quota-b.out"'
check "stored bytes stayed at the 200 MB boundary (bytes=${quota_bytes})" \
  '[[ "$quota_bytes" == "209715200" ]]'
check "only the winning row on the race note exists (rows=${quota_rows}, q-b=${quota_qb})" \
  '[[ "$quota_rows" == "20" && "$quota_qb" == "0" ]]'

if [[ -n "$control" ]]; then
  if (( failures > 0 )); then
    echo "ok: control '${control}' was caught (${failures} check(s) failed, as they must)"
    exit 0
  fi
  echo "FAIL: control '${control}' passed every check, so the test does not detect it"
  exit 1
fi
exit "$failures"
