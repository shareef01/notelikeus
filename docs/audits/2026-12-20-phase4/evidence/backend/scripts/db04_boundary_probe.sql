begin;
select tests.create_supabase_user('db04_probe@notelikeus.test');
select tests.authenticate_as('db04_probe@notelikeus.test');
select public.apply_note_change('1', 1, null, 'n1', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change('2', 2, null, 'n2', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
select public.apply_note_change('3', 3, null, 'n3', 'b', 100, 0, false, false, false, 0, null, '[]'::jsonb, '[]'::jsonb);
\pset pager off
select p_limit,
       jsonb_array_length(public.pull_changes(0, p_limit)->'changes') as returned,
       public.pull_changes(0, p_limit)->>'has_more' as has_more,
       public.pull_changes(0, p_limit)->>'wipe_generation' as wipe_generation
from (values (null::int), (0), (-5), (1), (2), (3), (100), (1000), (1001), (2000000)) as t(p_limit)
order by p_limit nulls first;
-- Explicit NULL argument form (not a typed NULL through a VALUES list)
select jsonb_array_length(public.pull_changes(0, null)->'changes') as null_limit_returned,
       public.pull_changes(0, null)->>'has_more' as null_limit_has_more;
rollback;
