-- Disposable-stack demonstration: after the temporary reversal, an authenticated owner can again
-- call the legacy finalizers directly and store caller-supplied (under-reported) metadata.
-- This is the trust hole DB-02 closed; rollback re-opens it until the Worker is also rolled back.
begin;
insert into auth.users (id, email, aud, role) values
  ('abababab-abab-4bab-8bab-abababababab', 'reversed-trust@notelikeus.test', 'authenticated', 'authenticated');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"abababab-abab-4bab-8bab-abababababab","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
\pset pager off
select '7-arg authenticated direct finalize' as call,
       public.finalize_note_attachment_put(
         '1', 'att-legacy7',
         public.expected_attachment_object_key('abababab-abab-4bab-8bab-abababababab', '1', 'att-legacy7'),
         'image/png', 1, false, 'image') as answer;
select '6-arg authenticated direct finalize' as call,
       public.finalize_note_attachment_put(
         '1', 'att-legacy6',
         public.expected_attachment_object_key('abababab-abab-4bab-8bab-abababababab', '1', 'att-legacy6'),
         'image/png', 1, 'image') as answer;
select attachment_id, size_bytes, mime_type
from public.note_attachments where owner_id = 'abababab-abab-4bab-8bab-abababababab' order by attachment_id;
rollback;
