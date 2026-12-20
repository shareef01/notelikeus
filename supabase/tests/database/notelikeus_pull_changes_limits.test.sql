-- DB-04: `pull_changes` normalises its page limit and reports `has_more` for that effective limit.
--
-- Before 20261220020000 a NULL limit happened to clamp the page to one row (PostgreSQL ignores NULL
-- in GREATEST) but `has_more` was computed against the raw NULL and came back JSON null. Zero,
-- negative and very large limits mixed the clamped page with the raw comparison too. Positive
-- limits 1..1000 keep their existing behaviour; the default is 100 and the maximum is 1000.

begin;
select plan(19);

select tests.create_supabase_user('pull_limits@notelikeus.test');
select tests.authenticate_as('pull_limits@notelikeus.test');

select public.apply_note_change(
  '1', 1, null, 'One', 'body', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb
);
select public.apply_note_change(
  '2', 2, null, 'Two', 'body', 200, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb
);
select public.apply_note_change(
  '3', 3, null, 'Three', 'body', 300, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb
);

-- Three changes exist. A NULL limit must behave like the documented default (100) and must answer
-- a real boolean, not JSON null.
select is(
  jsonb_array_length(public.pull_changes(0, null)->'changes'),
  3,
  'a NULL limit returns the default-sized page'
);
select is(
  jsonb_typeof(public.pull_changes(0, null)->'has_more'),
  'boolean',
  'has_more is a boolean for a NULL limit'
);
select is(
  public.pull_changes(0, null)->>'has_more',
  'false',
  'a NULL limit with fewer changes than the default reports no more'
);

-- Zero and negative limits clamp to one row, and has_more is compared with that clamped page.
select is(
  jsonb_array_length(public.pull_changes(0, 0)->'changes'),
  1,
  'a zero limit returns one row'
);
select is(
  public.pull_changes(0, 0)->>'has_more',
  'true',
  'a zero limit reports more changes after the one returned'
);
select is(
  jsonb_array_length(public.pull_changes(0, -5)->'changes'),
  1,
  'a negative limit returns one row'
);
select is(
  public.pull_changes(0, -5)->>'has_more',
  'true',
  'a negative limit reports more changes after the one returned'
);

-- Positive limits keep the exact behaviour existing clients rely on.
select is(
  jsonb_array_length(public.pull_changes(0, 2)->'changes'),
  2,
  'a positive limit returns that many changes'
);
select is(
  public.pull_changes(0, 2)->>'has_more',
  'true',
  'a positive limit reports more when more exist'
);
select is(
  jsonb_array_length(public.pull_changes(0, 3)->'changes'),
  3,
  'a positive limit equal to the count returns every change'
);
select is(
  public.pull_changes(0, 3)->>'has_more',
  'false',
  'a positive limit equal to the count reports no more'
);
select is(
  jsonb_array_length(public.pull_changes(0, 100)->'changes'),
  3,
  'the client page size (100) returns every change'
);
select is(
  public.pull_changes(0, 100)->>'has_more',
  'false',
  'the client page size reports no more'
);

-- Seed enough notes to prove the 1000-row cap and the 100-row default with a non-empty remainder.
reset role;
select notelikeus_internal.begin_sync_mutation();
insert into public.notes (note_id, local_id, owner_id, client_timestamp, color)
select g::text, g, tests.get_supabase_uid('pull_limits@notelikeus.test'), g::bigint, 0
from generate_series(4, 1001) as g;
select notelikeus_internal.end_sync_mutation();
select tests.authenticate_as('pull_limits@notelikeus.test');

select is(
  jsonb_array_length(public.pull_changes(0, 1000000)->'changes'),
  1000,
  'a huge limit is capped at 1000 rows'
);
select is(
  public.pull_changes(0, 1000000)->>'has_more',
  'true',
  'a capped page reports that a 1001st change remains'
);
select is(
  jsonb_array_length(public.pull_changes(0, 1001)->'changes'),
  1000,
  'a limit above the cap is still capped at 1000'
);
select is(
  jsonb_array_length(public.pull_changes(0, 1000)->'changes'),
  1000,
  'the maximum limit returns 1000 rows'
);
select is(
  jsonb_array_length(public.pull_changes(0, null)->'changes'),
  100,
  'a NULL limit returns the 100-row default even when more changes exist'
);
select is(
  public.pull_changes(0, null)->>'has_more',
  'true',
  'the default page reports the remaining changes'
);

select * from finish();
rollback;
