-- NEW-07: `clear_note_tombstone` removed a deletion without the per-owner write lock and without a
-- revision, so no other client learned of it and a stale copy there could bring the note back.
--
-- No current or released client calls it: restoring a deleted note goes through `restore_note`,
-- which takes the lock, deletes the tombstone itself and writes the note under a new revision.
-- Execution is revoked rather than the function dropped, so the rollback is one GRANT.
--
-- Rollback: GRANT EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) FROM PUBLIC, anon, authenticated;
