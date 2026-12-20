\pset pager off
\echo '== after temporary reversal: trusted RPC/core absent?'
select count(*) as worker_rpc_count from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_note_attachment_put_worker';
select count(*) as core_count from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='notelikeus_internal' and p.proname='finalize_note_attachment_put_core';
\echo '== legacy finalizer ACLs after reversal (authenticated restored, service_role revoked)'
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       coalesce(p.proacl::text, '<default>') as acl,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname='finalize_note_attachment_put' order by 2;
