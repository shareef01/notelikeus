#!/usr/bin/env bash
# NLK-03, with two real connections: two devices write the same note at the same moment against the
# same base revision. Exactly one write may apply; the other must get the revision conflict, carrying
# the winner's version, so neither edit is lost without the client knowing. pgTAP runs in one session
# and cannot hold a second transaction open, so this drives the local Supabase database directly.
#
# Both sessions run as `authenticated` with the same owner's claims, so row-level security applies,
# and call the generation-presenting `apply_note_change` a current client calls.
#
# Run against a local stack only (`npx supabase start`, then `npx supabase db reset`):
#   bash scripts/ops/note-write-race.test.sh
# It creates one throwaway auth user, and removes it and its rows again at the end.
#
# Negative controls: NOTE_RACE_CONTROL=revision-check (the base-revision comparison never conflicts)
# or NOTE_RACE_CONTROL=row-locks (no per-owner advisory lock and no FOR UPDATE on the note row)
# patches the core `apply_note_change` for the run, restores it on exit, and passes only if the race
# checks below catch the broken function.
set -uo pipefail

container="${NOTELIKEUS_DB_CONTAINER:-supabase_db_notelikeus}"
control="${NOTE_RACE_CONTROL:-}"
psql_db() { docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

core="public.apply_note_change(text,bigint,bigint,text,text,bigint,integer,boolean,boolean,boolean,integer,bigint,jsonb,jsonb,jsonb)"
uid="$(psql_db -c "select gen_random_uuid()")"
email="note-race-${uid}@notelikeus.test"
claims="{\"sub\":\"${uid}\",\"role\":\"authenticated\"}"
as_user="set local role authenticated; select set_config('request.jwt.claims', '${claims}', true);"
original_def=""

# One `apply_note_change` for note 88, printed as `result|status|revision|current revision|current title`.
write_note() {
  local title="$1" base="$2"
  cat <<SQL
select 'result', r->>'status', coalesce(r->>'revision', ''), coalesce(r->'current'->>'revision', ''),
       coalesce(r->'current'->>'title', '')
from (select public.apply_note_change(
  '88', 88::bigint, ${base}::bigint, '${title}', '${title} body', 200::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb, null::jsonb,
  (public.get_sync_generation()->>'wipe_generation')::bigint) as r) s;
SQL
}

cleanup() {
  if [[ -n "$original_def" ]]; then
    printf '%s;\n' "$original_def" | psql_db >/dev/null && echo "control: restored ${core}"
  fi
  psql_db >/dev/null <<SQL
begin;
select notelikeus_internal.begin_sync_mutation();
select public.present_wipe_generation(
  coalesce((select wipe_generation from public.account_sync_state where owner_id = '${uid}'), 0));
delete from public.notes where owner_id = '${uid}';
delete from public.note_tombstones where owner_id = '${uid}';
delete from public.sync_meta where owner_id = '${uid}';
delete from public.account_sync_state where owner_id = '${uid}';
delete from auth.users where id = '${uid}';
commit;
SQL
  rm -rf "$workdir"
}
workdir="$(mktemp -d)"
trap cleanup EXIT

psql_db >/dev/null -c "insert into auth.users (id, email, aud, role) values ('${uid}', '${email}', 'authenticated', 'authenticated')"

# The note both devices start from.
IFS='|' read -r _ seed_status base_rev _ _ < <(psql_db <<SQL | grep '^result|'
begin;
${as_user}
$(write_note 'Original' null)
commit;
SQL
)
if [[ "$seed_status" != "applied" || -z "$base_rev" ]]; then
  echo "FAIL: could not create the starting note (status '${seed_status}')"
  exit 1
fi

if [[ -n "$control" ]]; then
  original_def="$(psql_db -c "select pg_get_functiondef('${core}'::regprocedure)")"
  psql_db >/dev/null -v mode="$control" <<'SQL'
select set_config('race.mode', :'mode', false);
do $ctl$
declare
  d text := pg_get_functiondef('public.apply_note_change(text,bigint,bigint,text,text,bigint,integer,boolean,boolean,boolean,integer,bigint,jsonb,jsonb,jsonb)'::regprocedure);
  p text;
begin
  case current_setting('race.mode')
    when 'revision-check' then
      p := replace(d, 'IF p_base_revision IS NULL OR p_base_revision <> v_existing.revision THEN', 'IF false THEN');
    when 'row-locks' then
      p := replace(d, 'PERFORM pg_advisory_xact_lock(hashtextextended(''note_sync_write:'' || v_owner::text, 0));', '');
      if p = d then raise exception 'control: advisory lock not found'; end if;
      d := p;
      p := regexp_replace(d, '\s+FOR UPDATE;', ';');
    else
      raise exception 'unknown NOTE_RACE_CONTROL %', current_setting('race.mode');
  end case;
  if p = d then raise exception 'control: patch target not found'; end if;
  execute p;
end
$ctl$;
SQL
  [[ $? -eq 0 ]] || { echo "FAIL: could not apply control '${control}'"; exit 1; }
  echo "control: ${control} removed from ${core}"
fi

# Session A: writes on the shared base revision, then holds its transaction open for three seconds.
psql_db > "$workdir/a.out" <<SQL &
begin;
${as_user}
set application_name = 'note-race-a-${uid}';
$(write_note 'From A' "$base_rev")
select pg_sleep(3);
commit;
SQL
writer=$!

# Session B starts only once A has made its write and is holding the transaction.
for _ in $(seq 1 80); do
  holding="$(psql_db -c "select count(*) from pg_stat_activity
    where application_name = 'note-race-a-${uid}' and wait_event = 'PgSleep'")"
  [[ "$holding" == "1" ]] && break
  kill -0 "$writer" 2>/dev/null || break
  sleep 0.1
done
if [[ "$holding" != "1" ]]; then
  echo "FAIL: session A never reached its open transaction"
  exit 1
fi

# Session B: the same write, from the same base revision, while A's transaction is still open.
started=$(date +%s%N)
psql_db > "$workdir/b.out" <<SQL
begin;
${as_user}
$(write_note 'From B' "$base_rev")
commit;
SQL
b_exit=$?
waited_ms=$(( ($(date +%s%N) - started) / 1000000 ))
wait "$writer"
a_exit=$?

IFS='|' read -r _ a_status a_rev _ _ < <(grep '^result|' "$workdir/a.out")
IFS='|' read -r _ b_status _ b_cur_rev b_cur_title < <(grep '^result|' "$workdir/b.out")
IFS='|' read -r final_rev final_title final_content < <(psql_db -c \
  "select revision, title, content from public.notes where owner_id = '${uid}' and note_id = '88'")

failures=0
check() {
  if eval "$2"; then echo "ok: $1"; else echo "FAIL: $1"; failures=$((failures + 1)); fi
}
check "both sessions committed (A exit ${a_exit}, B exit ${b_exit})" '(( a_exit == 0 && b_exit == 0 ))'
check "session A applied (status '${a_status}', revision ${a_rev:-none} after base ${base_rev})" \
  '[[ "$a_status" == "applied" ]] && (( a_rev > base_rev ))'
check "session B got the revision conflict (status '${b_status}', waited ${waited_ms} ms)" \
  '[[ "$b_status" == "conflict" ]]'
check "the conflict carried A's version (revision ${b_cur_rev:-none}, title '${b_cur_title}')" \
  '[[ "$b_cur_rev" == "$a_rev" && "$b_cur_title" == "From A" ]]'
check "the stored note is A's write at A's revision (revision ${final_rev}, title '${final_title}')" \
  '[[ "$final_rev" == "$a_rev" && "$final_title" == "From A" && "$final_content" == "From A body" ]]'

if [[ -n "$control" ]]; then
  if (( failures > 0 )); then
    echo "ok: control '${control}' was caught (${failures} check(s) failed, as they must)"
    exit 0
  fi
  echo "FAIL: control '${control}' passed every check, so the test does not detect it"
  exit 1
fi
exit "$failures"
