-- Phase 4 DB query timing: EXPLAIN (ANALYZE, BUFFERS) on key RPCs and table queries.
-- Everything runs inside ONE transaction that ends with ROLLBACK: throwaway benchmark users
-- (0 / 1,000 / 10,000 notes) and their rows are never committed. Sequences advance only.
-- Usage: psql "$DB_URL" -v ON_ERROR_STOP=1 -X -f db-bench.sql
\set ON_ERROR_STOP on
\timing on
BEGIN;
\echo '=== setup: benchmark users ==='
INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-4000-8000-0000000a0000', 'perf-bench-0@local.test', '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('00000000-0000-4000-8000-0000000a0010', 'perf-bench-1k@local.test', '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('00000000-0000-4000-8000-0000000a0020', 'perf-bench-10k@local.test', '{}'::jsonb, '{}'::jsonb, now(), now());

-- Seeding writes bypass the app RPCs but must pass the sync-mutation guard, like the migrations' own backfills.
SELECT notelikeus_internal.begin_sync_mutation();

-- 1,000-note account: note 0 is the 2,000-line long note (same fixture as perf-p4.mjs), rest short.
INSERT INTO public.notes (note_id, local_id, owner_id, title, content, client_timestamp, color, is_pinned, is_archived, is_trashed, position)
SELECT
  i::text, i, '00000000-0000-4000-8000-0000000a0010',
  CASE WHEN i = 0 THEN 'A long note' ELSE 'Performance Note ' || i END,
  CASE WHEN i = 0 THEN (
    SELECT string_agg('Line ' || lpad(l::text, 5, '0') || ' of a long note, with some words.', E'\n' ORDER BY l)
    FROM generate_series(0, 1999) l
  ) ELSE 'Body text for note ' || i || ' with #tag and a few more words so the preview wraps onto a second line.' END,
  1700000000000 - i * 1000, 0, (i > 0 AND i < 4), false, false, i
FROM generate_series(0, 999) i;

-- 10,000-note account: identical fixture at the account's note cap, plus 200 tombstones and 500 attachments.
INSERT INTO public.notes (note_id, local_id, owner_id, title, content, client_timestamp, color, is_pinned, is_archived, is_trashed, position)
SELECT
  i::text, i, '00000000-0000-4000-8000-0000000a0020',
  CASE WHEN i = 0 THEN 'A long note' ELSE 'Performance Note ' || i END,
  CASE WHEN i = 0 THEN (
    SELECT string_agg('Line ' || lpad(l::text, 5, '0') || ' of a long note, with some words.', E'\n' ORDER BY l)
    FROM generate_series(0, 1999) l
  ) ELSE 'Body text for note ' || i || ' with #tag and a few more words so the preview wraps onto a second line.' END,
  1700000000000 - i * 1000, 0, (i > 0 AND i < 4), false, false, i
FROM generate_series(0, 9999) i;

INSERT INTO public.note_tombstones (note_id, owner_id, deleted_at)
SELECT 'tomb-' || i, '00000000-0000-4000-8000-0000000a0020', now() - (i || ' minutes')::interval
FROM generate_series(0, 199) i;

INSERT INTO public.note_attachments (attachment_id, owner_id, note_id, object_key, mime_type, size_bytes, attachment_type, committed_at)
SELECT 'att-' || i, '00000000-0000-4000-8000-0000000a0020', (i + 1)::text,
       '00000000-0000-4000-8000-0000000a0020/' || (i + 1) || '/att-' || i || '.png',
       'image/png', 4096, 'image', now() - (i || ' minutes')::interval
FROM generate_series(0, 499) i;

SELECT notelikeus_internal.end_sync_mutation();
\echo '=== seeded: notes per bench user ==='
SELECT owner_id, count(*) AS notes, max(revision) AS head_revision FROM public.notes WHERE owner_id IN ('00000000-0000-4000-8000-0000000a0000','00000000-0000-4000-8000-0000000a0010','00000000-0000-4000-8000-0000000a0020') GROUP BY owner_id ORDER BY notes;
SELECT count(*) AS tombstones_10k FROM public.note_tombstones WHERE owner_id = '00000000-0000-4000-8000-0000000a0020';
SELECT count(*) AS attachments_10k FROM public.note_attachments WHERE owner_id = '00000000-0000-4000-8000-0000000a0020';
SELECT pg_size_pretty(pg_total_relation_size('public.notes')) AS notes_total_size;

-- ---------------------------------------------------------------------------------------------
-- bench0: empty account
-- ---------------------------------------------------------------------------------------------
\echo '=== [bench0] fetch_snapshot_page notes (empty account) x3 ==='
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000a0000', 'role', 'authenticated')::text, true) AS claims_bench0;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_user_attachments();
RESET ROLE;

-- ---------------------------------------------------------------------------------------------
-- bench1k: 1,000 notes (one 2,000-line note)
-- ---------------------------------------------------------------------------------------------
\echo '=== [bench1k] fetch_snapshot_page notes page1 x3 ==='
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000a0010', 'role', 'authenticated')::text, true) AS claims_bench1k;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
\echo '=== [bench1k] fetch_snapshot_page notes page2 (after 500) x2 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', '500', 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', '500', 500);
\echo '=== [bench1k] pull_changes(0,100) x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
\echo '=== [bench1k] fetch_full_snapshot x2 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_full_snapshot();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_full_snapshot();
\echo '=== [bench1k] direct notes query (RLS): page by note_id x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT n.note_id, n.title, n.content FROM public.notes n WHERE n.owner_id = auth.uid() AND (NULL::text IS NULL OR n.note_id > NULL::text) ORDER BY n.note_id LIMIT 500;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT n.note_id, n.title, n.content FROM public.notes n WHERE n.owner_id = auth.uid() AND (NULL::text IS NULL OR n.note_id > NULL::text) ORDER BY n.note_id LIMIT 500;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT count(*) FROM public.notes n WHERE n.owner_id = auth.uid();
\echo '=== [bench1k] apply_note_change update note 42 (rolled back via savepoint) x3 ==='
SELECT revision AS rev42_1k FROM public.notes WHERE owner_id = auth.uid() AND note_id = '42' \gset
SAVEPOINT w1;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_1k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w1;
SAVEPOINT w2;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_1k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w2;
SAVEPOINT w3;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_1k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w3;
\echo '=== [bench1k] apply_note_change insert note 1000 (rolled back via savepoint) x3 ==='
SAVEPOINT i1;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('1000', 1000, NULL::bigint, 'New benchmark note', 'Body text for note 1000 with #tag and a few more words so the preview wraps onto a second line.', 1700000000002, 0, false, false, false, 1000, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT i1;
SAVEPOINT i2;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('1000', 1000, NULL::bigint, 'New benchmark note', 'Body text for note 1000 with #tag and a few more words so the preview wraps onto a second line.', 1700000000002, 0, false, false, false, 1000, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT i2;
SAVEPOINT i3;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('1000', 1000, NULL::bigint, 'New benchmark note', 'Body text for note 1000 with #tag and a few more words so the preview wraps onto a second line.', 1700000000002, 0, false, false, false, 1000, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT i3;
\echo '=== [bench1k] apply_note_delete note 999 (rolled back via savepoint) x2 ==='
SELECT revision AS rev999_1k FROM public.notes WHERE owner_id = auth.uid() AND note_id = '999' \gset
SAVEPOINT d1;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_delete('999', :rev999_1k);
ROLLBACK TO SAVEPOINT d1;
SAVEPOINT d2;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_delete('999', :rev999_1k);
ROLLBACK TO SAVEPOINT d2;
RESET ROLE;

-- ---------------------------------------------------------------------------------------------
-- bench10k: 10,000 notes (one 2,000-line note), 200 tombstones, 500 attachments
-- ---------------------------------------------------------------------------------------------
\echo '=== [bench10k] fetch_snapshot_page notes page1 x3 ==='
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000a0020', 'role', 'authenticated')::text, true) AS claims_bench10k;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', NULL, 500);
\echo '=== [bench10k] fetch_snapshot_page notes mid-page (after 5000) x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', '5000', 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', '5000', 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('notes', '5000', 500);
\echo '=== [bench10k] fetch_snapshot_page tombstones x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('tombstones', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('tombstones', NULL, 500);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_snapshot_page('tombstones', NULL, 500);
\echo '=== [bench10k] pull_changes(0,100) x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(0, 100);
\echo '=== [bench10k] pull_changes(tail,100) x3 ==='
SELECT (max(revision) - 150) AS tail_cursor FROM public.notes WHERE owner_id = auth.uid() \gset
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(:tail_cursor, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(:tail_cursor, 100);
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.pull_changes(:tail_cursor, 100);
\echo '=== [bench10k] get_sync_generation x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.get_sync_generation();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.get_sync_generation();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.get_sync_generation();
\echo '=== [bench10k] list_user_attachments x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_user_attachments();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_user_attachments();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_user_attachments();
\echo '=== [bench10k] list_pending_deleted_attachments x2 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_pending_deleted_attachments();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.list_pending_deleted_attachments();
\echo '=== [bench10k] fetch_full_snapshot (legacy fallback) x2 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_full_snapshot();
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.fetch_full_snapshot();
\echo '=== [bench10k] direct notes query (RLS): page by note_id x3 ==='
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT n.note_id, n.title, n.content FROM public.notes n WHERE n.owner_id = auth.uid() AND (NULL::text IS NULL OR n.note_id > NULL::text) ORDER BY n.note_id LIMIT 500;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT n.note_id, n.title, n.content FROM public.notes n WHERE n.owner_id = auth.uid() AND (NULL::text IS NULL OR n.note_id > NULL::text) ORDER BY n.note_id LIMIT 500;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT count(*) FROM public.notes n WHERE n.owner_id = auth.uid();
\echo '=== [bench10k] apply_note_change update note 42 (rolled back via savepoint) x3 ==='
SELECT revision AS rev42_10k FROM public.notes WHERE owner_id = auth.uid() AND note_id = '42' \gset
SAVEPOINT w10a;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_10k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w10a;
SAVEPOINT w10b;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_10k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w10b;
SAVEPOINT w10c;
EXPLAIN (ANALYZE, BUFFERS, TIMING) SELECT public.apply_note_change('42', 42, :rev42_10k, 'Performance Note 42', 'Updated body text for the benchmark run. Body text for note 42 with #tag and a few more words so the preview wraps onto a second line.', 1700000000001, 0, false, false, false, 42, NULL, '[]'::jsonb, '[]'::jsonb, NULL::jsonb, 0);
ROLLBACK TO SAVEPOINT w10c;
RESET ROLE;

-- Leave no trace: everything above is rolled back.
ROLLBACK;
\echo '=== post-rollback: benchmark users must not exist ==='
SELECT count(*) AS benchmark_users_after_rollback FROM auth.users WHERE id IN ('00000000-0000-4000-8000-0000000a0000','00000000-0000-4000-8000-0000000a0010','00000000-0000-4000-8000-0000000a0020');
