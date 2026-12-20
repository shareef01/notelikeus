-- Runs first (alphabetical). Installs pgTAP + vendored Basejump test helpers for RLS/auth simulation.
-- Source: https://github.com/usebasejump/supabase-test-helpers (v0.0.6), trimmed to required functions.

create extension if not exists pgtap with schema extensions;

create schema if not exists tests;
create schema if not exists test_overrides;

grant usage on schema tests to anon, authenticated, service_role;
alter default privileges in schema tests revoke execute on functions from public;
alter default privileges in schema tests grant execute on functions to anon, authenticated, service_role;

grant usage on schema test_overrides to anon, authenticated, service_role;
alter default privileges in schema test_overrides revoke execute on functions from public;
alter default privileges in schema test_overrides grant execute on functions to anon, authenticated, service_role;

create or replace function tests.create_supabase_user(
    identifier text,
    email text default null,
    phone text default null,
    metadata jsonb default null
)
returns uuid
security definer
set search_path = auth, pg_temp
as $$
declare
    user_id uuid;
begin
    user_id := extensions.uuid_generate_v4();
    insert into auth.users (id, email, phone, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values (
        user_id,
        coalesce(email, concat(user_id, '@test.com')),
        phone,
        jsonb_build_object('test_identifier', identifier) || coalesce(metadata, '{}'::jsonb),
        '{}'::jsonb,
        now(),
        now()
    );
    return user_id;
end;
$$ language plpgsql;

create or replace function tests.get_supabase_user(identifier text)
returns json
security definer
set search_path = auth, pg_temp
as $$
declare
    supabase_user json;
begin
    select json_build_object(
        'id', id,
        'email', email,
        'phone', phone,
        'raw_user_meta_data', raw_user_meta_data,
        'raw_app_meta_data', raw_app_meta_data
    )
    into supabase_user
    from auth.users
    where raw_user_meta_data ->> 'test_identifier' = identifier
    limit 1;

    if supabase_user is null or supabase_user -> 'id' is null then
        raise exception 'User with identifier % not found', identifier;
    end if;

    return supabase_user;
end;
$$ language plpgsql;

create or replace function tests.get_supabase_uid(identifier text)
returns uuid
security definer
set search_path = auth, pg_temp
as $$
declare
    supabase_user uuid;
begin
    select id
    into supabase_user
    from auth.users
    where raw_user_meta_data ->> 'test_identifier' = identifier
    limit 1;

    if supabase_user is null then
        raise exception 'User with identifier % not found', identifier;
    end if;

    return supabase_user;
end;
$$ language plpgsql;

-- Signs in as [identifier] the way a fresh GoTrue session does: the access token's `amr` claim says
-- the user authenticated just now. Destructive RPCs read it (20261104000000); use
-- tests.authenticate_as_signed_in_at for a session that signed in longer ago.
create or replace function tests.authenticate_as(identifier text)
returns void
as $$
begin
    perform tests.authenticate_as_signed_in_at(identifier, now());
end;
$$ language plpgsql;

create or replace function tests.authenticate_as_signed_in_at(identifier text, signed_in_at timestamptz)
returns void
as $$
declare
    user_data json;
    original_auth_data text;
begin
    original_auth_data := current_setting('request.jwt.claims', true);
    user_data := tests.get_supabase_user(identifier);

    if user_data is null or user_data ->> 'id' is null then
        raise exception 'User with identifier % not found', identifier;
    end if;

    perform set_config('role', 'authenticated', true);
    perform set_config(
        'request.jwt.claims',
        json_build_object(
            'sub', user_data ->> 'id',
            'email', user_data ->> 'email',
            'phone', user_data ->> 'phone',
            'user_metadata', user_data -> 'raw_user_meta_data',
            'app_metadata', user_data -> 'raw_app_meta_data',
            'amr', json_build_array(
                json_build_object('method', 'otp', 'timestamp', floor(extract(epoch from signed_in_at))::bigint)
            )
        )::text,
        true
    );
exception
    when others then
        set local role authenticated;
        set local "request.jwt.claims" to original_auth_data;
        raise;
end;
$$ language plpgsql;

create or replace function tests.clear_authentication()
returns void
as $$
begin
    perform set_config('role', 'anon', true);
    perform set_config('request.jwt.claims', null, true);
end;
$$ language plpgsql;

create or replace function tests.rls_enabled(testing_schema text)
returns text
as $$
    select is(
        (
            select count(pc.relname)::integer
            from pg_class pc
            join pg_namespace pn on pn.oid = pc.relnamespace and pn.nspname = rls_enabled.testing_schema
            join pg_type pt on pt.oid = pc.reltype
            where relrowsecurity = false
        ),
        0,
        'All tables in the ' || testing_schema || ' schema should have row level security enabled'
    );
$$ language sql;

create or replace function tests.rls_enabled(testing_schema text, testing_table text)
returns text
as $$
    select is(
        (
            select count(*)::integer
            from pg_class pc
            join pg_namespace pn
                on pn.oid = pc.relnamespace
                and pn.nspname = rls_enabled.testing_schema
                and pc.relname = rls_enabled.testing_table
            join pg_type pt on pt.oid = pc.reltype
            where relrowsecurity = true
        ),
        1,
        testing_table || ' in the ' || testing_schema || ' schema should have row level security enabled'
    );
$$ language sql;

-- DB-02: finalize attachment metadata the way the Worker does — through the service-role RPC, with
-- the signed-in test user's id as the owner. The helper runs as its owner (`postgres`), so the
-- trusted RPC's `current_user` check accepts it and `auth.uid()` still reads the test JWT claims.
-- Two overloads mirror the public six- and seven-argument signatures so existing call sites keep
-- their shape. Tests that assert what an authenticated caller itself may call use the public RPCs
-- directly.
create or replace function tests.finalize_note_attachment_put(
    p_note_id text,
    p_attachment_id text,
    p_object_key text,
    p_mime_type text,
    p_size_bytes bigint,
    p_attachment_type text default 'image'
)
returns jsonb
language sql
security definer
set search_path = public
as $$
    select public.finalize_note_attachment_put_worker(
        auth.uid(), p_note_id, p_attachment_id, p_object_key, p_mime_type,
        p_size_bytes, false, p_attachment_type
    );
$$;

create or replace function tests.finalize_note_attachment_put(
    p_note_id text,
    p_attachment_id text,
    p_object_key text,
    p_mime_type text,
    p_size_bytes bigint,
    p_provisional boolean,
    p_attachment_type text
)
returns jsonb
language sql
security definer
set search_path = public
as $$
    select public.finalize_note_attachment_put_worker(
        auth.uid(), p_note_id, p_attachment_id, p_object_key, p_mime_type,
        p_size_bytes, p_provisional, p_attachment_type
    );
$$;

-- OBS-6: claim pending account-deletion requests until one belongs to a fixture owner.
--
-- `list_pending_account_deletions` is a global queue. A dirty local/CI database can still hold
-- unrelated account_deletion_requests rows left by E2E runs, and those sort ahead of the fixture
-- rows; asserting that a single claim is the fixture owner then fails for reasons that have nothing
-- to do with the rotation logic under test. This helper calls the real sweep RPC one row at a time
-- (so ordering and last_attempted_at rotation are exercised exactly as in production) and skips
-- claims for owners the caller is not interested in. It never truncates or edits the queue; the
-- caller runs inside a transaction it rolls back, so skipped rows are left as they were.
--
-- Fails loudly on an empty/null owner list, an empty or malformed claim, or a safety cap: if the
-- rotation never reaches a pending fixture owner, the test should fail rather than hang or pass.
create or replace function tests.claim_next_pending_account_deletion(p_owner_ids uuid[])
returns jsonb
language plpgsql
set search_path = public
as $$
declare
    v_batch jsonb;
    v_claimed jsonb;
    v_total integer;
    v_seen integer := 0;
    v_cap integer;
begin
    if p_owner_ids is null or coalesce(array_length(p_owner_ids, 1), 0) = 0 then
        raise exception 'claim_next_pending_account_deletion needs at least one fixture owner';
    end if;
    if exists (select 1 from unnest(p_owner_ids) as owner_id where owner_id is null) then
        raise exception 'claim_next_pending_account_deletion owner list must not contain null';
    end if;

    -- One full rotation claims every pending row once, so twice the row count plus two is enough
    -- to reach any pending fixture owner while still bounding a broken rotation.
    select count(*) into v_total from public.account_deletion_requests;
    v_cap := (v_total * 2) + 2;

    loop
        v_batch := public.list_pending_account_deletions(1);
        if v_batch is null or jsonb_typeof(v_batch) is distinct from 'array' then
            raise exception 'list_pending_account_deletions did not return a JSON array';
        end if;
        if jsonb_array_length(v_batch) = 0 then
            raise exception 'list_pending_account_deletions returned no request';
        end if;
        v_claimed := v_batch -> 0;
        if v_claimed is null or jsonb_typeof(v_claimed) is distinct from 'object'
           or (v_claimed ->> 'owner_id') is null then
            raise exception 'list_pending_account_deletions returned a malformed claim';
        end if;

        v_seen := v_seen + 1;
        if (v_claimed ->> 'owner_id')::uuid = any (p_owner_ids) then
            return v_claimed;
        end if;
        if v_seen >= v_cap then
            raise exception
                'claim_next_pending_account_deletion did not reach a fixture owner in % claims',
                v_seen;
        end if;
    end loop;
end;
$$;

begin;
select plan(1);
select ok(true, 'test helpers installed');
select * from finish();
rollback;
