#!/usr/bin/env bash
# Role/ACL/defence-in-depth probes on the migrated p4bt DB. Each case is its own rolled-back tx.
set -uo pipefail
psql_db() { PGPASSWORD=postgres psql -h 127.0.0.1 -p 58325 -U postgres -d postgres -X -v ON_ERROR_STOP=0 -qtA "$@"; }
failures=0
check() { if grep -qF "$2" <<<"$3"; then echo "ok: $1"; else echo "FAIL: $1 (missing '$2'); output: $(tr '\n' ' ' <<<"$3" | cut -c1-400)"; failures=$((failures + 1)); fi; }
check_clean() { if grep -qiE 'ERROR|FATAL' <<<"$2"; then echo "FAIL: $1 (unexpected error); output: $(tr '\n' ' ' <<<"$2" | cut -c1-400)"; failures=$((failures + 1)); else echo "ok: $1"; fi; }

uid_own='12121212-1212-4121-8121-121212121212'
uid_other='13131313-1313-4131-8131-131313131313'
uid_svc='14141414-1414-4141-8141-141414141414'
claims_own="{\"sub\":\"${uid_own}\",\"role\":\"authenticated\"}"
claims_other="{\"sub\":\"${uid_other}\",\"role\":\"authenticated\"}"
claims_svc="{\"sub\":\"${uid_svc}\",\"role\":\"authenticated\"}"

# 1. authenticated cannot call old 7-arg finalize
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-old7@notelikeus.test','authenticated','authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.finalize_note_attachment_put('1','a7','owners/${uid_own}/notes/1/a7','image/png',1,false,'image');
rollback;
SQL
)"
check "authenticated old 7-arg finalize: permission denied (42501)" "permission denied for function finalize_note_attachment_put" "$out"

# 2. authenticated cannot call old 6-arg finalize
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-old6@notelikeus.test','authenticated','authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.finalize_note_attachment_put('1','a6','owners/${uid_own}/notes/1/a6','image/png',1,'image');
rollback;
SQL
)"
check "authenticated old 6-arg finalize: permission denied (42501)" "permission denied for function finalize_note_attachment_put" "$out"

# 3. anon cannot call worker RPC
out="$(psql_db 2>&1 <<SQL
begin;
set local role anon;
select public.finalize_note_attachment_put_worker('${uid_own}','1','a','owners/${uid_own}/notes/1/a','image/png',1,false,'image');
rollback;
SQL
)"
check "anon worker finalize RPC: permission denied (42501)" "permission denied for function finalize_note_attachment_put_worker" "$out"

# 4. authenticated cannot call worker RPC (grant revoked)
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-worker@notelikeus.test','authenticated','authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.finalize_note_attachment_put_worker('${uid_own}','1','a','owners/${uid_own}/notes/1/a','image/png',1,false,'image');
rollback;
SQL
)"
check "authenticated worker finalize RPC: permission denied (42501)" "permission denied for function finalize_note_attachment_put_worker" "$out"

# 5. authenticated cannot call internal core (grant revoked, schema not exposed)
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-core@notelikeus.test','authenticated','authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select notelikeus_internal.finalize_note_attachment_put_core('${uid_own}','1','a','owners/${uid_own}/notes/1/a','image/png',1,false,'image');
rollback;
SQL
)"
check "authenticated internal core: permission denied (42501)" "permission denied for function finalize_note_attachment_put_core" "$out"

# 6. defence-in-depth current_user gate: temporary grant to authenticated still refused by gate
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-gate@notelikeus.test','authenticated','authenticated');
grant execute on function public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.finalize_note_attachment_put_worker('${uid_own}','1','a','owners/${uid_own}/notes/1/a','image/png',1,false,'image');
rollback;
SQL
)"
check "worker RPC current_user gate refuses authenticated even with temporary EXECUTE" "only the attachments Worker service role may finalize uploads" "$out"

# 7. defence-in-depth core owner check: temporary grant to authenticated lets own owner through
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_own}','acl-own@notelikeus.test','authenticated','authenticated');
grant execute on function notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.apply_note_change('1',1,null,'n','b',100,0,false,false,false,0,null,'[]'::jsonb,'[]'::jsonb);
select notelikeus_internal.finalize_note_attachment_put_core('${uid_own}','1','own-1','owners/${uid_own}/notes/1/own-1','image/png',5,false,'image')->>'attachment_id';
rollback;
SQL
)"
check "internal core accepts authenticated caller finalizing its own owner (defence-in-depth path)" "own-1" "$out"
check_clean "internal core own-owner call produced no unexpected error" "$out"

# 8. defence-in-depth core owner check: temporary grant + other owner is refused
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values
  ('${uid_own}','acl-own2@notelikeus.test','authenticated','authenticated'),
  ('${uid_other}','acl-other@notelikeus.test','authenticated','authenticated');
grant execute on function notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text) to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '${claims_own}', true);
select public.apply_note_change('1',1,null,'n','b',100,0,false,false,false,0,null,'[]'::jsonb,'[]'::jsonb);
select notelikeus_internal.finalize_note_attachment_put_core('${uid_other}','1','x-1','owners/${uid_other}/notes/1/x-1','image/png',5,false,'image');
rollback;
SQL
)"
check "internal core refuses authenticated caller naming another owner" "not authorized" "$out"

# 9. service_role is trusted by the worker RPC (explicit owner; no auth.uid needed)
out="$(psql_db 2>&1 <<SQL
begin;
insert into auth.users (id,email,aud,role) values ('${uid_svc}','acl-svc@notelikeus.test','authenticated','authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '${claims_svc}', true);
select public.apply_note_change('1',1,null,'n','b',100,0,false,false,false,0,null,'[]'::jsonb,'[]'::jsonb);
reset role;
set local role service_role;
select set_config('request.jwt.claims', null, true);
select public.finalize_note_attachment_put_worker('${uid_svc}','1','svc-1','owners/${uid_svc}/notes/1/svc-1','image/png',7,false,'image')->>'attachment_id';
select mime_type || '|' || size_bytes || '|' || owner_id from public.note_attachments where owner_id='${uid_svc}' and attachment_id='svc-1';
rollback;
SQL
)"
check "service_role worker RPC accepted" "svc-1" "$out"
check "service_role trusted row stored with explicit owner and metadata" "image/png|7|${uid_svc}" "$out"
check_clean "service_role worker RPC produced no unexpected error" "$out"

echo "DB ACL/role probe: ${failures} failure(s)"
exit "$failures"
