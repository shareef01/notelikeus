-- TEMPORARY REVERSAL FOR THE DISPOSABLE p4bt STACK ONLY. Not a committed migration and never applied
-- to any hosted or owner database. It reproduces the DB-02 rollback state on the migrated DB:
--   * restores EXECUTE on both legacy finalize overloads to authenticated (their pre-DB-02 grant),
--   * revokes the service_role EXECUTE that DB-02 added to those legacy overloads,
--   * drops the trusted Worker RPC and its internal core.
-- The existing migration-history row for 20261220010000 is deliberately left in place: this is a
-- rollback rehearsal, not a history rewrite. A real rollback would ship this as a new migration.
begin;
grant execute on function public.finalize_note_attachment_put(text, text, text, text, bigint, boolean, text) to authenticated;
grant execute on function public.finalize_note_attachment_put(text, text, text, text, bigint, text) to authenticated;
revoke execute on function public.finalize_note_attachment_put(text, text, text, text, bigint, boolean, text) from service_role;
revoke execute on function public.finalize_note_attachment_put(text, text, text, text, bigint, text) from service_role;
drop function public.finalize_note_attachment_put_worker(uuid, text, text, text, text, bigint, boolean, text);
drop function notelikeus_internal.finalize_note_attachment_put_core(uuid, text, text, text, text, bigint, boolean, text);
commit;
