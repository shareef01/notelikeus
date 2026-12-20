-- finalize_note_attachment_put must take the per-owner note write lock (20261220000000).
--
-- A note deletion racing a finalization used to leave a live attachment row on a tombstoned note:
-- finalize checked the note, `apply_note_delete` committed its tombstone and missed the not-yet-
-- inserted row, and finalize then committed the row live. The orphan sweep only sees rows with
-- `deleted_at IS NOT NULL`, so that row could never be reclaimed.
--
-- pgTAP runs in one session and cannot hold two transactions open, so this file pins the mechanism:
-- the note write lock is held after finalization returns, in a transaction where no earlier RPC
-- took it. The notes are seeded directly under the mutation guard for exactly that reason; going
-- through `apply_note_change` would acquire the same lock and prove nothing. The two-session
-- interleaving was reproduced and re-checked separately (see the migration header).

begin;
select plan(5);

select tests.create_supabase_user('finalize_lock_a@notelikeus.test');
select tests.create_supabase_user('finalize_lock_b@notelikeus.test');

select notelikeus_internal.begin_sync_mutation();
insert into public.notes (note_id, local_id, owner_id, client_timestamp, color)
values
  ('1', 1, tests.get_supabase_uid('finalize_lock_a@notelikeus.test'), 100::bigint, 0),
  ('2', 2, tests.get_supabase_uid('finalize_lock_b@notelikeus.test'), 100::bigint, 0);
select notelikeus_internal.end_sync_mutation();

-- A: the 7-argument arity the Worker calls.
select tests.authenticate_as('finalize_lock_a@notelikeus.test');
select public.finalize_note_attachment_put(
  '1', 'att1', public.expected_attachment_object_key(auth.uid(), '1', 'att1'),
  'image/png', 10::bigint, false, 'image'
);
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and ((l.classid::bigint << 32) | l.objid::bigint)
        = hashtextextended('note_sync_write:' || auth.uid()::text, 0)
  ),
  'finalize_note_attachment_put holds the per-owner note write lock'
);
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and ((l.classid::bigint << 32) | l.objid::bigint)
        = hashtextextended('note_attachment_quota:' || auth.uid()::text, 0)
  ),
  'and still holds the per-owner quota lock it took before'
);

-- B: the 6-argument compatibility overload delegates to the same function and lock.
select tests.authenticate_as('finalize_lock_b@notelikeus.test');
select public.finalize_note_attachment_put(
  '2', 'att2', public.expected_attachment_object_key(auth.uid(), '2', 'att2'),
  'image/png', 10::bigint, 'image'
);
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and ((l.classid::bigint << 32) | l.objid::bigint)
        = hashtextextended('note_sync_write:' || auth.uid()::text, 0)
  ),
  'the 6-argument overload takes the same note write lock'
);

-- A finalize that reaches a tombstoned note is refused and leaves no row.
select tests.authenticate_as('finalize_lock_a@notelikeus.test');
select public.apply_note_delete(
  '1', (select revision from public.notes where note_id = '1' and owner_id = auth.uid())
);
select throws_ok(
  $$ select public.finalize_note_attachment_put(
       '1', 'att3', public.expected_attachment_object_key(auth.uid(), '1', 'att3'),
       'image/png', 10::bigint, 'image'
     ) $$,
  '22023',
  'note is tombstoned',
  'finalizing an upload after the note was tombstoned is refused'
);
select is(
  (select count(*)::int from public.note_attachments
   where owner_id = tests.get_supabase_uid('finalize_lock_a@notelikeus.test')
     and attachment_id = 'att3'),
  0,
  'the refused finalization created no attachment row'
);

select * from finish();
rollback;
