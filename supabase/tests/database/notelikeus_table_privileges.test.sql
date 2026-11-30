-- SEC-02: the API roles hold only the table privileges they use.
--
-- TRUNCATE ignores row-level security and fires no row triggers, and `anon` is never signed in. See
-- 20261130000000_revoke_unused_table_privileges.sql.

begin;
select plan(8);

select is(
  (select count(*)::int
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
      and (has_table_privilege('anon', c.oid, 'SELECT')
        or has_table_privilege('anon', c.oid, 'INSERT')
        or has_table_privilege('anon', c.oid, 'UPDATE')
        or has_table_privilege('anon', c.oid, 'DELETE')
        or has_table_privilege('anon', c.oid, 'TRUNCATE')
        or has_table_privilege('anon', c.oid, 'REFERENCES')
        or has_table_privilege('anon', c.oid, 'TRIGGER'))),
  0,
  'anon holds no privilege on any public table'
);

select is(
  (select count(*)::int
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
      and (has_table_privilege('authenticated', c.oid, 'TRUNCATE')
        or has_table_privilege('authenticated', c.oid, 'REFERENCES')
        or has_table_privilege('authenticated', c.oid, 'TRIGGER'))),
  0,
  'authenticated holds no TRUNCATE, REFERENCES or TRIGGER on any public table'
);

-- What the RPCs write through, as the caller, stays.
select ok(
  has_table_privilege('authenticated', 'public.notes', 'SELECT, INSERT, UPDATE, DELETE'),
  'authenticated keeps the row privileges the RPCs use on notes'
);
select ok(
  has_table_privilege('authenticated', 'public.note_attachments', 'SELECT, INSERT, UPDATE, DELETE'),
  'authenticated keeps the row privileges the RPCs use on note_attachments'
);

-- The same holds for a table a later migration creates.
create table public.sec02_probe (id int);
select ok(not has_table_privilege('anon', 'public.sec02_probe', 'SELECT'), 'a new table is not granted to anon');
select ok(
  not has_table_privilege('authenticated', 'public.sec02_probe', 'TRUNCATE'),
  'a new table does not grant TRUNCATE to authenticated'
);

-- And TRUNCATE, which RLS would not filter, is refused outright.
set local role authenticated;
select throws_ok('truncate public.notes', '42501', null, 'authenticated cannot truncate notes');
reset role;
set local role anon;
select throws_ok('select count(*) from public.notes', '42501', null, 'anon cannot read notes at all');
reset role;

select * from finish();
rollback;
