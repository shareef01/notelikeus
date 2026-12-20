\pset pager off
\echo '== migration count / version'
select count(*) as migrations, max(version) as max_version from supabase_migrations.schema_migrations;

\echo '== function ACL + properties (trust boundary functions)'
select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as fn,
       pg_get_userbyid(p.proowner) as owner,
       p.prosecdef as security_definer,
       p.proconfig as proconfig,
       coalesce(p.proacl::text, '<default>') as acl,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
       has_function_privilege('postgres', p.oid, 'EXECUTE') as postgres_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname = 'public' and p.proname in (
        'finalize_note_attachment_put', 'finalize_note_attachment_put_worker',
        'request_account_deletion', 'request_account_deletion_for',
        'list_pending_account_deletions', 'mark_account_auth_user_deleted',
        'complete_account_deletion', 'pull_changes', 'apply_note_change',
        'claim_note_attachment_content', 'finalize_note_attachment_delete'))
   or (n.nspname = 'notelikeus_internal' and p.proname in (
        'finalize_note_attachment_put_core', 'begin_sync_mutation', 'end_sync_mutation'))
order by 1;

\echo '== PUBLIC EXECUTE on trust boundary functions via aclexplode (should be none)'
select n.nspname || '.' || p.proname as fn, a.grantee, pg_get_userbyid(a.grantee) as grantee_name,
       a.privilege_type
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
where (n.nspname || '.' || p.proname) in (
  'public.finalize_note_attachment_put_worker', 'public.finalize_note_attachment_put',
  'public.request_account_deletion', 'public.list_pending_account_deletions',
  'notelikeus_internal.finalize_note_attachment_put_core')
order by 1, 2, 4;

\echo '== schema exposure / usage'
select nspname, nspacl::text as acl from pg_namespace where nspname in ('public','notelikeus_internal','tests','test_overrides') order by 1;
select has_schema_privilege('anon','notelikeus_internal','USAGE') as anon_internal_usage,
       has_schema_privilege('authenticated','notelikeus_internal','USAGE') as auth_internal_usage,
       has_schema_privilege('service_role','notelikeus_internal','USAGE') as svc_internal_usage;

\echo '== lock order in finalize bodies (first lock occurrence order)'
select p.proname,
       position('note_sync_write:' in pg_get_functiondef(p.oid)) as pos_note_lock,
       position('note_attachment_quota:' in pg_get_functiondef(p.oid)) as pos_quota_lock,
       position('current_user NOT IN' in pg_get_functiondef(p.oid)) as pos_current_user_gate,
       position("'service_role'" in pg_get_functiondef(p.oid)) as pos_service_role_literal
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public','notelikeus_internal')
  and p.proname in ('finalize_note_attachment_put_worker','finalize_note_attachment_put_core','finalize_note_attachment_put')
order by 1;

\echo '== worker RPC gate text'
select substring(pg_get_functiondef(p.oid) from 'IF current_user[^;]+;') as gate
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';

\echo '== security definer helpers (info)'
select n.nspname || '.' || p.proname as fn, p.prosecdef, p.proconfig
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public','notelikeus_internal','tests') and p.prosecdef
order by 1;
