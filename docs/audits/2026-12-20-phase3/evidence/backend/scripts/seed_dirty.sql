-- Synthetic unrelated account_deletion_requests rows for OBS-6 dirty-stack verification.
-- Owners are not auth users; these rows emulate leftover E2E queue entries. All rolled back only
-- when removed; this rehearsal DB is disposable.
begin;
select notelikeus_internal.begin_sync_mutation();
insert into public.account_deletion_requests (owner_id, requested_at, auth_user_deleted_at) values
  ('11111111-1111-4111-8111-111111111101', now() - interval '30 days', null),
  ('11111111-1111-4111-8111-111111111102', now() - interval '7 days',  null),
  ('11111111-1111-4111-8111-111111111103', now() - interval '3 days',  now() - interval '2 days'),
  ('11111111-1111-4111-8111-111111111104', now() - interval '1 day',   null),
  ('11111111-1111-4111-8111-111111111105', now() - interval '12 hours', null),
  ('11111111-1111-4111-8111-111111111106', now() - interval '5 hours',  now() - interval '4 hours'),
  ('11111111-1111-4111-8111-111111111107', now() - interval '3 hours',  null),
  ('11111111-1111-4111-8111-111111111108', now() - interval '90 minutes', null),
  ('11111111-1111-4111-8111-111111111109', now() - interval '45 minutes', null),
  ('11111111-1111-4111-8111-111111111110', now() - interval '15 minutes', now() - interval '5 minutes'),
  ('11111111-1111-4111-8111-111111111111', now() - interval '2 minutes', null),
  ('11111111-1111-4111-8111-111111111112', now() - interval '30 seconds', null);
-- One unrelated row already attempted (last_attempted_at); another settled.
update public.account_deletion_requests
   set last_attempted_at = now() - interval '20 minutes'
 where owner_id = '11111111-1111-4111-8111-111111111109';
select notelikeus_internal.end_sync_mutation();
commit;
