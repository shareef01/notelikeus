-- DB-02: authoritative attachment metadata is written only by the Worker's service-role RPC.
--
-- `finalize_note_attachment_put` used to trust the caller's `size_bytes` and `mime_type`, so an
-- authenticated owner could call it directly and under-report (or rewrite) a committed row's
-- stored bytes, bypassing the 200 MB quota. The Worker now finalizes through
-- `finalize_note_attachment_put_worker` with the size and type it measured from the real request,
-- and the old seven- and six-argument user-callable RPCs are no longer executable by users.

begin;
select plan(49);

select tests.create_supabase_user('trust_a@notelikeus.test');
select tests.create_supabase_user('trust_b@notelikeus.test');
select tests.create_supabase_user('trust_q@notelikeus.test');
select tests.create_supabase_user('trust_lock@notelikeus.test');
select tests.create_supabase_user('trust_legacy@notelikeus.test');

-- A note seeded directly under the mutation guard, as the caller (postgres) before any RLS role is
-- assumed: no advisory locks have been taken for this owner yet, which is what lets the lock
-- assertions at the end prove the trusted path itself takes them.
select notelikeus_internal.begin_sync_mutation();
insert into public.notes (note_id, local_id, owner_id, client_timestamp, color)
values ('1', 1, tests.get_supabase_uid('trust_lock@notelikeus.test'), 100, 0);
select notelikeus_internal.end_sync_mutation();

-- ---------------------------------------------------------------------------------------------
-- ACLs: users hold no EXECUTE on any finalize path; the service role holds the trusted one.
-- ---------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege(
    'authenticated',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'authenticated cannot call the seven-argument finalize'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,text)',
    'EXECUTE'
  ),
  'authenticated cannot call the six-argument finalize'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'authenticated cannot call the Worker finalize RPC'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'anon cannot call the seven-argument finalize'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,text)',
    'EXECUTE'
  ),
  'anon cannot call the six-argument finalize'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'anon cannot call the Worker finalize RPC'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'authenticated cannot execute the internal finalize body directly'
);
select ok(
  not has_function_privilege(
    'anon',
    'notelikeus_internal.finalize_note_attachment_put_core(uuid,text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'anon cannot execute the internal finalize body directly'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.finalize_note_attachment_put_worker(uuid,text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'the service role can call the trusted finalize RPC'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ) and has_function_privilege(
    'service_role',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,text)',
    'EXECUTE'
  ),
  'the service role keeps the legacy finalizers for rollback'
);

-- ---------------------------------------------------------------------------------------------
-- Setup: A has notes 1 and 2, B has note 9, Q has notes 1 and 2, and trust_lock has a note seeded
-- directly under the mutation guard (no advisory locks taken yet).
-- ---------------------------------------------------------------------------------------------
select tests.authenticate_as('trust_a@notelikeus.test');
select public.apply_note_change('1', 1, null, 'One', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change('2', 2, null, 'Two', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select tests.authenticate_as('trust_b@notelikeus.test');
select public.apply_note_change('9', 9, null, 'Nine', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select tests.authenticate_as('trust_q@notelikeus.test');
select public.apply_note_change('1', 1, null, 'One', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change('2', 2, null, 'Two', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);

-- ---------------------------------------------------------------------------------------------
-- A direct RPC from an authenticated owner is refused before any row is written.
-- ---------------------------------------------------------------------------------------------
select tests.authenticate_as('trust_a@notelikeus.test');
select throws_ok(
  $$ select public.finalize_note_attachment_put(
       '1', 'forged', public.expected_attachment_object_key(auth.uid(), '1', 'forged'),
       'image/png', 1, false, 'image'
     ) $$,
  '42501', null,
  'an authenticated owner cannot call the seven-argument finalize directly'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put(
       '1', 'forged', public.expected_attachment_object_key(auth.uid(), '1', 'forged'),
       'image/png', 1, 'image'
     ) $$,
  '42501', null,
  'an authenticated owner cannot call the six-argument finalize directly'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       auth.uid(), '1', 'forged',
       public.expected_attachment_object_key(auth.uid(), '1', 'forged'),
       'image/png', 1, false, 'image'
     ) $$,
  '42501', null,
  'an authenticated owner cannot call the Worker finalize RPC directly'
);
select is(
  (select count(*)::int from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test')),
  0,
  'none of the forged finalize attempts created a row'
);
select throws_ok(
  $$ insert into public.note_attachments (attachment_id, owner_id, note_id, object_key, mime_type, size_bytes)
     values ('forged-direct', auth.uid(), '1',
             public.expected_attachment_object_key(auth.uid(), '1', 'forged-direct'),
             'image/png', 1) $$,
  '42501', 'direct table mutation not allowed',
  'a direct table write still cannot forge metadata'
);

-- ---------------------------------------------------------------------------------------------
-- The trusted Worker path writes exactly the metadata it was given, and a user cannot rewrite it.
-- ---------------------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(
  (public.finalize_note_attachment_put_worker(
     tests.get_supabase_uid('trust_a@notelikeus.test'),
     '1', 'att1',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '1', 'att1'
     ),
     'image/webp', 5242880, true, 'image'
   )->>'attachment_id'),
  'att1',
  'the service role can finalize a provisional upload for the verified owner'
);
select is(
  (select size_bytes from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  5242880::bigint,
  'the authoritative size is stored'
);
select is(
  (select mime_type from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  'image/webp'::text,
  'the authoritative MIME type is stored'
);
select is(
  (select committed_at from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  null::timestamptz,
  'a provisional upload stays provisional'
);

-- The legacy six-argument overload still works for the service role (the rollback/old-Worker path).
select set_config(
  'request.jwt.claims',
  json_build_object('sub', tests.get_supabase_uid('trust_a@notelikeus.test'), 'role', 'service_role')::text,
  true
);
select is(
  (public.finalize_note_attachment_put(
     '2', 'legacy6',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '2', 'legacy6'
     ),
     'image/png', 128, 'image'
   )->>'attachment_id'),
  'legacy6',
  'the six-argument legacy finalize still works for the service role'
);
select ok(
  (select committed_at is not null from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'legacy6'),
  'a legacy upload still commits at upload'
);

select tests.authenticate_as('trust_a@notelikeus.test');
select throws_ok(
  $$ select public.finalize_note_attachment_put(
       '1', 'att1', public.expected_attachment_object_key(auth.uid(), '1', 'att1'),
       'image/png', 1, false, 'image'
     ) $$,
  '42501', null,
  'the owner cannot rewrite the committed row through the old RPC'
);
select throws_ok(
  $$ update public.note_attachments set size_bytes = 1, mime_type = 'image/png'
     where owner_id = auth.uid() and attachment_id = 'att1' $$,
  '42501', 'direct table mutation not allowed',
  'the owner cannot rewrite the committed row through the table'
);
select is(
  (select size_bytes from public.note_attachments
   where owner_id = auth.uid() and attachment_id = 'att1'),
  5242880::bigint,
  'the stored size is still the Worker-authoritative value'
);
select is(
  (select mime_type from public.note_attachments
   where owner_id = auth.uid() and attachment_id = 'att1'),
  'image/webp'::text,
  'the stored MIME type is still the Worker-authoritative value'
);

-- ---------------------------------------------------------------------------------------------
-- Ownership, key, and metadata validation on the trusted path.
-- ---------------------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '9', 'other',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_a@notelikeus.test'), '9', 'other'
       ),
       'image/png', 10, false, 'image'
     ) $$,
  '22023', 'note not found',
  'trusted finalize refuses a note the verified owner does not own'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'other',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_a@notelikeus.test'), '9', 'other'
       ),
       'image/png', 10, false, 'image'
     ) $$,
  '22023', 'object_key does not match owner namespace',
  'trusted finalize refuses an object key for another owner namespace'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'badmime',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'badmime'
       ),
       'text/html', 10, false, 'image'
     ) $$,
  '22023', 'mime type not allowed',
  'trusted finalize still rejects a disallowed MIME type'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'toobig',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'toobig'
       ),
       'image/png', 10485761, false, 'image'
     ) $$,
  '22023', 'size_bytes must be between 1 and 10485760',
  'trusted finalize still rejects an oversize byte count'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       null, '9', 'noowner',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_b@notelikeus.test'), '9', 'noowner'
       ),
       'image/png', 10, false, 'image'
     ) $$,
  '28000', 'not authenticated',
  'trusted finalize requires an explicit owner'
);

-- ---------------------------------------------------------------------------------------------
-- Quota: exactly 200 MB fits, one more byte does not, and an id re-finalized does not double count.
-- ---------------------------------------------------------------------------------------------
select count(public.finalize_note_attachment_put_worker(
  tests.get_supabase_uid('trust_q@notelikeus.test'),
  '1', 'fill' || i,
  public.expected_attachment_object_key(
    tests.get_supabase_uid('trust_q@notelikeus.test'), '1', 'fill' || i
  ),
  'image/png', 10485760, false, 'image'
)) from generate_series(1, 20) as i;
select is(
  notelikeus_internal.attachment_stored_bytes(
    tests.get_supabase_uid('trust_q@notelikeus.test'), ''
  ),
  209715200::bigint,
  'twenty 10 MB uploads fill the 200 MB quota exactly'
);
select throws_ok(
  $$ select public.finalize_note_attachment_put_worker(
       tests.get_supabase_uid('trust_q@notelikeus.test'), '2', 'over',
       public.expected_attachment_object_key(
         tests.get_supabase_uid('trust_q@notelikeus.test'), '2', 'over'
       ),
       'image/png', 1, false, 'image'
     ) $$,
  '22023', 'user attachment quota exceeded',
  'one more byte over the quota is refused through the trusted path'
);
select is(
  (public.finalize_note_attachment_put_worker(
     tests.get_supabase_uid('trust_q@notelikeus.test'),
     '1', 'fill1',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_q@notelikeus.test'), '1', 'fill1'
     ),
     'image/png', 10485760, false, 'image'
   )->>'attachment_id'),
  'fill1',
  're-finalizing an existing id counts only the other rows and stays at the boundary'
);

-- ---------------------------------------------------------------------------------------------
-- Duplicate/retry semantics: one row, committed is a one-way door.
-- ---------------------------------------------------------------------------------------------
select is(
  (public.finalize_note_attachment_put_worker(
     tests.get_supabase_uid('trust_a@notelikeus.test'),
     '1', 'att1',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '1', 'att1'
     ),
     'image/webp', 5242880, false, 'image'
   )->>'attachment_id'),
  'att1',
  'a repeated trusted finalize of the same id succeeds'
);
select is(
  (select count(*)::int from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  1,
  'the retry leaves exactly one row'
);
select ok(
  (select committed_at is not null from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  'a non-provisional retry commits the row'
);
select is(
  (public.finalize_note_attachment_put_worker(
     tests.get_supabase_uid('trust_a@notelikeus.test'),
     '1', 'att1',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '1', 'att1'
     ),
     'image/webp', 5242880, true, 'image'
   )->>'attachment_id'),
  'att1',
  'a later provisional retry of the same id succeeds'
);
select ok(
  (select committed_at is not null from public.note_attachments
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att1'),
  'a later provisional retry leaves the row committed'
);

-- ---------------------------------------------------------------------------------------------
-- Content claims still bind the id and are untouched by the trusted finalize.
-- ---------------------------------------------------------------------------------------------
select tests.authenticate_as('trust_a@notelikeus.test');
select is(
  public.claim_note_attachment_content('1', 'att-claim', repeat('a', 64))->>'allowed',
  'true',
  'an authenticated owner can claim content for a provisional upload'
);
select set_config('role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(
  (public.finalize_note_attachment_put_worker(
     tests.get_supabase_uid('trust_a@notelikeus.test'),
     '1', 'att-claim',
     public.expected_attachment_object_key(
       tests.get_supabase_uid('trust_a@notelikeus.test'), '1', 'att-claim'
     ),
     'image/png', 64, false, 'image'
   )->>'attachment_id'),
  'att-claim',
  'the trusted path finalizes an upload that has a content claim'
);
select is(
  (select count(*)::int from public.note_attachment_content_claims
   where owner_id = tests.get_supabase_uid('trust_a@notelikeus.test') and attachment_id = 'att-claim'),
  1,
  'finalization leaves the content claim in place'
);
select tests.authenticate_as('trust_a@notelikeus.test');
select is(
  public.claim_note_attachment_content('1', 'att-claim', repeat('b', 64))->>'reason',
  'content_conflict',
  'a different content hash for the finalized id is still refused'
);

-- ---------------------------------------------------------------------------------------------
-- DB-01 lock order is preserved in the trusted body and the legacy body, and the trusted path
-- really holds both per-owner locks until commit.
-- ---------------------------------------------------------------------------------------------
select ok(
  (select position('note_sync_write:' in p.prosrc) between 1
          and position('note_attachment_quota:' in p.prosrc)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'notelikeus_internal'
     and p.proname = 'finalize_note_attachment_put_core'),
  'the trusted finalize body takes the note write lock before the quota lock'
);
select ok(
  (select position('note_sync_write:' in p.prosrc) between 1
          and position('note_attachment_quota:' in p.prosrc)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'finalize_note_attachment_put'
     and p.pronargs = 7),
  'the legacy seven-argument finalize keeps the same lock order for rollback'
);

select set_config('role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.finalize_note_attachment_put_worker(
  tests.get_supabase_uid('trust_lock@notelikeus.test'),
  '1', 'locked',
  public.expected_attachment_object_key(
    tests.get_supabase_uid('trust_lock@notelikeus.test'), '1', 'locked'
  ),
  'image/png', 10, false, 'image'
);
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and ((l.classid::bigint << 32) | l.objid::bigint)
        = hashtextextended(
            'note_sync_write:' || tests.get_supabase_uid('trust_lock@notelikeus.test')::text, 0
          )
  ),
  'the trusted finalize holds the per-owner note write lock after returning'
);
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and ((l.classid::bigint << 32) | l.objid::bigint)
        = hashtextextended(
            'note_attachment_quota:' || tests.get_supabase_uid('trust_lock@notelikeus.test')::text, 0
          )
  ),
  'the trusted finalize also holds the per-owner quota lock'
);

-- ---------------------------------------------------------------------------------------------
-- Rollback-path coverage: while the old finalizers are revoked from users, the legacy bodies
-- (which tests used to exercise as `authenticated`) must still work when the grant is restored.
-- The temporary grant below is local to this test transaction, so parallel pgTAP files never see
-- it; it is revoked again before the test ends and exercises the real authenticated role and RLS.
-- ---------------------------------------------------------------------------------------------
select set_config('role', 'postgres', true);
select tests.authenticate_as('trust_legacy@notelikeus.test');
select apply_note_change('5', 5, null, 'Legacy', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select set_config('role', 'postgres', true);
grant execute on function public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)
  to authenticated;
grant execute on function public.finalize_note_attachment_put(text,text,text,text,bigint,text)
  to authenticated;
select tests.authenticate_as('trust_legacy@notelikeus.test');
select public.finalize_note_attachment_put(
  '5', 'legacy7', public.expected_attachment_object_key(auth.uid(), '5', 'legacy7'),
  'image/png', 3, false, 'image'
);
select is(
  (select size_bytes from public.note_attachments
   where owner_id = auth.uid() and attachment_id = 'legacy7'),
  3::bigint,
  'the restored legacy seven-argument grant still finalizes as its authenticated owner'
);
select public.finalize_note_attachment_put(
  '5', 'legacy6', public.expected_attachment_object_key(auth.uid(), '5', 'legacy6'),
  'image/webp', 4, 'image'
);
select is(
  (select mime_type from public.note_attachments
   where owner_id = auth.uid() and attachment_id = 'legacy6'),
  'image/webp'::text,
  'the restored legacy six-argument grant still finalizes as its authenticated owner'
);
select set_config('role', 'postgres', true);
revoke execute on function public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)
  from authenticated;
revoke execute on function public.finalize_note_attachment_put(text,text,text,text,bigint,text)
  from authenticated;
select ok(
  not has_function_privilege(
    'authenticated',
    'public.finalize_note_attachment_put(text,text,text,text,bigint,boolean,text)',
    'EXECUTE'
  ),
  'the temporary legacy grant is revoked again before the test ends'
);

select * from finish();
rollback;
