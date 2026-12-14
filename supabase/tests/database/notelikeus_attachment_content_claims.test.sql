-- claim_note_attachment_content: an attachment id holds one content hash, first claim wins (AUD-06).

begin;
select plan(17);

select tests.create_supabase_user('claim_a@notelikeus.test');
select tests.create_supabase_user('claim_b@notelikeus.test');

select tests.authenticate_as('claim_a@notelikeus.test');
select public.apply_note_change(
  '1', 1::bigint, null::bigint,
  't', 'b', 100::bigint, 0, false, false, false, 0, null::bigint,
  '[]'::jsonb, '[]'::jsonb
);

select is(
  public.claim_note_attachment_content('1', 'img', repeat('a', 64)),
  jsonb_build_object('allowed', true, 'content_sha256', repeat('a', 64)),
  'the first upload of an id claims its hash'
);
select is(
  public.claim_note_attachment_content('1', 'img', upper(repeat('a', 64))),
  jsonb_build_object('allowed', true, 'content_sha256', repeat('a', 64)),
  'a retry with the same bytes (hash in any case) is allowed'
);
select is(
  public.claim_note_attachment_content('1', 'img', repeat('b', 64)),
  jsonb_build_object('allowed', false, 'reason', 'content_conflict', 'content_sha256', repeat('a', 64)),
  'different bytes under the same id are refused and the claimed hash is reported'
);
select is(
  public.claim_note_attachment_content('1', 'img', 'not-a-hash'),
  jsonb_build_object('allowed', false, 'reason', 'invalid'),
  'a malformed hash is refused as invalid'
);
select is(
  public.claim_note_attachment_content('1', '../escape', repeat('a', 64)),
  jsonb_build_object('allowed', false, 'reason', 'invalid'),
  'a malformed attachment id is refused as invalid'
);
select throws_ok(
  $$ select public.claim_note_attachment_content('404', 'img2', repeat('a', 64)) $$,
  '22023',
  'note not found',
  'a claim needs a live note the caller owns'
);
select throws_ok(
  $$ select * from public.note_attachment_content_claims $$,
  '42501',
  null,
  'users cannot read the claims table directly'
);
select throws_ok(
  $$ delete from public.note_attachment_content_claims $$,
  '42501',
  null,
  'users cannot delete a claim to re-claim an id with other bytes'
);

-- Account isolation: B's identical ids are B's own, and B cannot touch A's.
select tests.authenticate_as('claim_b@notelikeus.test');
select throws_ok(
  $$ select public.claim_note_attachment_content('1', 'img', repeat('b', 64)) $$,
  '22023',
  'note not found',
  'another account cannot claim against a note it does not own'
);
select public.apply_note_change(
  '1', 1::bigint, null::bigint,
  't', 'b', 100::bigint, 0, false, false, false, 0, null::bigint,
  '[]'::jsonb, '[]'::jsonb
);
select is(
  public.claim_note_attachment_content('1', 'img', repeat('b', 64)),
  jsonb_build_object('allowed', true, 'content_sha256', repeat('b', 64)),
  'the same note and attachment ids in another account are an independent identity'
);

-- A terminally deleted id cannot be claimed again.
select tests.authenticate_as('claim_a@notelikeus.test');
select public.finalize_note_attachment_put(
  '1', 'gone', public.expected_attachment_object_key(auth.uid(), '1', 'gone'), 'image/png', 10, 'image'
);
select public.begin_note_attachment_delete('1', 'gone');
select is(
  public.claim_note_attachment_content('1', 'gone', repeat('c', 64))->>'reason',
  (
    select case when public.attachment_delete_is_terminal(a) then 'terminally_deleted' end
    from public.note_attachments a
    where a.owner_id = auth.uid() and a.attachment_id = 'gone'
  ),
  'a claimed-for-deletion id answers terminally_deleted exactly when the delete is terminal'
);

-- The per-note bound keeps the table from being filled by direct RPC calls.
select is(
  (
    select count(*)::int from generate_series(1, 205) g
    where (public.claim_note_attachment_content('1', 'bulk' || g, repeat('d', 64))->>'reason') = 'too_many'
  ),
  -- 'img' plus 199 bulk claims reach the limit of 200; the remaining 6 are refused.
  6,
  'claims per note are bounded'
);

-- Pictures deleted for good stop counting: after deleting one bulk picture, the note takes another.
select public.finalize_note_attachment_put(
  '1', 'bulk1', public.expected_attachment_object_key(auth.uid(), '1', 'bulk1'), 'image/png', 10, 'image'
);
select public.begin_note_attachment_delete('1', 'bulk1');
select is(
  public.claim_note_attachment_content('1', 'after-delete', repeat('e', 64))->>'allowed',
  'true',
  'a terminally deleted picture frees its claim slot'
);

select tests.clear_authentication();
select throws_ok(
  $$ select public.claim_note_attachment_content('1', 'img', repeat('a', 64)) $$,
  '42501',
  null,
  'anonymous callers cannot execute the claim'
);

-- Purging an attachment row (as the purge function does) removes its claim.
set local role postgres;
select is(
  (select count(*)::int from public.note_attachment_content_claims
   where owner_id = tests.get_supabase_uid('claim_a@notelikeus.test') and attachment_id = 'bulk1'),
  1,
  'bulk1 holds a claim before its row is purged'
);
-- The same guarded delete purge_deleted_note_attachment performs (it also requires the note gone).
select notelikeus_internal.begin_sync_mutation();
delete from public.note_attachments
where owner_id = tests.get_supabase_uid('claim_a@notelikeus.test') and attachment_id = 'bulk1';
select notelikeus_internal.end_sync_mutation();
select is(
  (select count(*)::int from public.note_attachment_content_claims
   where owner_id = tests.get_supabase_uid('claim_a@notelikeus.test') and attachment_id = 'bulk1'),
  0,
  'a purged attachment takes its claim with it'
);

select is(
  (select prosecdef from pg_proc where proname = 'claim_note_attachment_content'),
  true,
  'the claim runs as definer, so the table needs no grants'
);

select * from finish();
rollback;
