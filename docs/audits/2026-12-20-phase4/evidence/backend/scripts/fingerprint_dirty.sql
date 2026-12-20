-- Fingerprint of unrelated synthetic queue rows (owners 11111111-...): exact row set, count and hash.
select count(*) as unrelated_rows,
       md5(coalesce(string_agg(
         owner_id::text || '|' || requested_at::text || '|' ||
         coalesce(auth_user_deleted_at::text, 'NULL') || '|' ||
         coalesce(last_attempted_at::text, 'NULL'), E'\n'
         order by owner_id), '')) as unrelated_fingerprint
from public.account_deletion_requests
where owner_id::text like '11111111-1111-4111-8111-1111111111%';
select count(*) as total_rows from public.account_deletion_requests;
