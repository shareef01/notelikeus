-- tests.claim_next_pending_account_deletion negative/positive guard checks (rolled-back tx).
-- Run on the dirty stack: 12 unrelated pending rows => cap = 2*12+2 = 26 claims.
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare v text;
begin
  -- empty array
  begin
    perform tests.claim_next_pending_account_deletion('{}'::uuid[]);
    raise exception 'UNEXPECTED: empty list accepted';
  exception when others then
    if sqlerrm like 'UNEXPECTED%' then raise; end if;
    raise notice 'empty list -> %', sqlerrm;
  end;
  -- null array
  begin
    perform tests.claim_next_pending_account_deletion(null::uuid[]);
    raise exception 'UNEXPECTED: null list accepted';
  exception when others then
    if sqlerrm like 'UNEXPECTED%' then raise; end if;
    raise notice 'null list -> %', sqlerrm;
  end;
  -- null element
  begin
    perform tests.claim_next_pending_account_deletion(array[null::uuid]);
    raise exception 'UNEXPECTED: null element accepted';
  exception when others then
    if sqlerrm like 'UNEXPECTED%' then raise; end if;
    raise notice 'null element -> %', sqlerrm;
  end;
  -- non-pending owner: helper must exhaust its bounded cap instead of hanging
  begin
    perform tests.claim_next_pending_account_deletion(array['99999999-9999-4999-8999-999999999999'::uuid]);
    raise exception 'UNEXPECTED: non-pending owner accepted';
  exception when others then
    if sqlerrm like 'UNEXPECTED%' then raise; end if;
    raise notice 'non-pending owner -> %', sqlerrm;
  end;
  -- positive control: pending owner that is oldest in rotation (owner ...101)
  v := (tests.claim_next_pending_account_deletion(array['11111111-1111-4111-8111-111111111101'::uuid]))->>'owner_id';
  raise notice 'pending owner positive -> %', v;
end $$;
rollback;
