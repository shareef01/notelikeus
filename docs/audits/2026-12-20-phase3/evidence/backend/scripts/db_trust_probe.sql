-- DB trust/quota/terminal/owner-binding probes on the migrated DB, all inside one rolled-back tx.
\set ON_ERROR_STOP on
begin;
create function pg_temp.expect_error(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'NO_ERROR';
exception when others then
  return sqlstate || '|' || sqlerrm;
end $$;

\pset pager off
\echo '== fixtures (synthetic users and notes through the real user RPC)'
insert into auth.users (id, email, aud, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'probe-quota-a@notelikeus.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'probe-note-d@notelikeus.test', 'authenticated', 'authenticated'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'probe-terminal@notelikeus.test', 'authenticated', 'authenticated'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'probe-tombstone@notelikeus.test', 'authenticated', 'authenticated'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'probe-mime@notelikeus.test', 'authenticated', 'authenticated');

-- Create notes as each user through the real RPC. note_id must equal local_id's text form.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change('2', 2, null, 'n2', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","role":"authenticated"}', true);
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
reset role;
select set_config('request.jwt.claims', null, true);

\echo '== 1. quota: 20 max-size rows on one note accepted (exact 209715200 boundary)'
select count(*) as accepted_rows
from generate_series(1, 20) g
where (public.finalize_note_attachment_put_worker(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '1',
  'q' || lpad(g::text, 2, '0'),
  public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '1', 'q' || lpad(g::text, 2, '0')),
  'image/png', 10485760, false, 'image'))->>'attachment_id' is not null;
select count(*) as rows_on_note, sum(size_bytes) as stored_bytes
from public.note_attachments where owner_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

\echo '== 2. same note, 21st attachment -> per-note 20 limit (count checked before quota)'
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','1','q21',
  public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','1','q21'),
  'image/png',1,false,'image')$$) as err_note_limit;

\echo '== 3. another note, 1 byte over the 209715200 user quota -> quota exceeded'
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','over1',
  public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','over1'),
  'image/png',1,false,'image')$$) as err_quota;

\echo '== 4. isolated per-note 20 limit on a low-quota user (20 x 100 bytes accepted, 21st refused)'
select count(*) as d_accepted
from generate_series(1, 20) g
where (public.finalize_note_attachment_put_worker(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','1','d' || lpad(g::text, 2, '0'),
  public.expected_attachment_object_key('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','1','d' || lpad(g::text, 2, '0')),
  'image/png',100,false,'image'))->>'attachment_id' is not null;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','1','d21',
  public.expected_attachment_object_key('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','1','d21'),
  'image/png',100,false,'image')$$) as err_d_note_limit;
select count(*) as d_rows, sum(size_bytes) as d_bytes
from public.note_attachments where owner_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

\echo '== 5. size / MIME / type / id / key / note validation (user A note 2 has room, quota is full)'
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','b0',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','b0'),'image/png',0,false,'image')$$) as err_size_zero;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bn',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bn'),'image/png',null,false,'image')$$) as err_size_null;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bx',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bx'),'image/png',10485761,false,'image')$$) as err_size_too_big;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bm',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bm'),'text/plain',10,false,'image')$$) as err_bad_mime;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bt',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bt'),'image/png',10,false,'audio')$$) as err_bad_type;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bad/id',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bad/id'),'image/png',10,false,'image')$$) as err_bad_id;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','bk',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2','other'),'image/png',10,false,'image')$$) as err_bad_key;
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','missing','mn',public.expected_attachment_object_key('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','missing','mn'),'image/png',10,false,'image')$$) as err_missing_note;

\echo '== 6. normalized MIME stored lower-case without parameters'
select public.finalize_note_attachment_put_worker(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','1','mime-1',
  public.expected_attachment_object_key('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','1','mime-1'),
  'IMAGE/PNG; charset=binary', 5, false, 'image')->>'attachment_id' as mime_row_created;
select mime_type, size_bytes, owner_id
from public.note_attachments where owner_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' and attachment_id = 'mime-1';

\echo '== 7. terminal gate: delete claim then finalize refuses as a value, not an exception'
select public.finalize_note_attachment_put_worker(
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc','1','del-1',
  public.expected_attachment_object_key('cccccccc-cccc-4ccc-8ccc-cccccccccccc','1','del-1'),
  'image/png',10,false,'image')->>'attachment_id' as del1_created;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","role":"authenticated"}', true);
select public.begin_note_attachment_delete('1','del-1') as begin_delete;
reset role;
select set_config('request.jwt.claims', null, true);
select public.finalize_note_attachment_put_worker(
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc','1','del-1',
  public.expected_attachment_object_key('cccccccc-cccc-4ccc-8ccc-cccccccccccc','1','del-1'),
  'image/png',999,false,'image') as terminal_gate_answer;
select deleted_at is not null as deleted, delete_claimed_at is not null as claimed, size_bytes
from public.note_attachments where owner_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' and attachment_id = 'del-1';

\echo '== 8. note tombstone gate (after apply_note_delete)'
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","role":"authenticated"}', true);
select public.apply_note_delete('1', (select revision from public.notes where owner_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' and note_id = '1')) as tombstone_applied;
reset role;
select set_config('request.jwt.claims', null, true);
select pg_temp.expect_error($$select public.finalize_note_attachment_put_worker(
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd','1','mm-1',
  public.expected_attachment_object_key('dddddddd-dddd-4ddd-8ddd-dddddddddddd','1','mm-1'),
  'image/png',10,false,'image')$$) as err_tombstoned;

rollback;
