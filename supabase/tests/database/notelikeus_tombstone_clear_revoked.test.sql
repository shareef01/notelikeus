-- NEW-07: a signed-in user can only lift a deletion by restoring the note.

begin;
select plan(4);

select ok(
  not has_function_privilege('authenticated', 'public.clear_note_tombstone(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.clear_note_tombstone(text)', 'EXECUTE'),
  'no API role may clear a tombstone'
);

insert into auth.users (id, email)
values ('77777777-7777-7777-7777-777777777777', 'tombstone@notelikeus.test');

select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"77777777-7777-7777-7777-777777777777","role":"authenticated"}',
  true
);
set local role authenticated;

select public.apply_note_change(
  '1', 1::bigint, null::bigint, 'gone', '', 1::bigint, 0, false, false, false, 0,
  null::bigint, '[]'::jsonb, '[]'::jsonb
);
select public.apply_note_delete('1', (select revision from public.notes where note_id = '1'));

select throws_ok(
  $$ select public.clear_note_tombstone('1') $$,
  '42501',
  null,
  'the call is refused'
);
select throws_ok(
  $$ delete from public.note_tombstones where note_id = '1' $$,
  null,
  null,
  'and so is deleting the row directly'
);
select is(
  public.restore_note(
    '1', 1::bigint, null::bigint, 'back', '', 2::bigint, 0, false, false, false, 0,
    null::bigint, '[]'::jsonb, '[]'::jsonb
  )->>'status',
  'applied',
  'while restore_note still lifts the deletion'
);

select * from finish();
rollback;
