-- A note deletion racing an attachment finalization left a live attachment on a tombstoned note.
--
-- `finalize_note_attachment_put` took only the per-owner quota lock. `apply_note_delete`,
-- `apply_note_change` and `restore_note` take the per-owner `note_sync_write` lock instead, and
-- `apply_note_delete` updates `note_attachments` while holding only that lock. Two sessions could
-- therefore interleave as:
--
--   1. finalize runs `assert_live_owned_note` and sees the note live;
--   2. `apply_note_delete` commits: it soft-deletes the attachment rows it can see, deletes the
--      note and writes the tombstone (its `UPDATE` does not see the row finalize has not inserted
--      yet);
--   3. finalize inserts, or revives through its ON CONFLICT update, the row with
--      `deleted_at = NULL` and commits.
--
-- The result was a live, committed attachment row on a tombstoned note. `list_user_attachments`
-- returned it, while `list_orphaned_deleted_attachments` and `claim_orphaned_attachment_for_delete`
-- (both require `deleted_at IS NOT NULL`) could never reclaim it, so the hosted sweep missed it and
-- its bytes stayed in R2 and counted against quota until a wipe, account deletion, or an explicit
-- owner DELETE of an attachment no live note references. Reproduced with two local sessions against
-- the previous definition: the note and tombstone committed, and the attachment row stayed live
-- (`deleted_at` NULL, `committed_at` set) with its content claim kept.
--
-- `finalize_note_attachment_put` now takes the per-owner note write lock first and the quota lock
-- second -- the same order `delete_all_user_cloud_data` and `request_account_deletion_for` already
-- use -- before reading the note or any attachment row. It therefore serializes with every note
-- writer:
--   * a delete that wins leaves a tombstone the finalizer sees, and finalization refuses
--     ("note is tombstoned");
--   * a finalization that wins is visible to the delete's `UPDATE note_attachments`, which then
--     soft-deletes the row in the same transaction as the tombstone.
-- Every other writer that takes both locks takes them in the same order, so no deadlock is
-- introduced. The 6-argument compatibility overload delegates here and takes the same lock.
--
-- Grants are unchanged: CREATE OR REPLACE keeps the existing ACL.
--
-- Rollback: restore `finalize_note_attachment_put` from
-- 20261102000000_owner_write_order_and_stored_quota.sql (the only difference is the added
-- `note_sync_write` lock). No data changes either way.

CREATE OR REPLACE FUNCTION public.finalize_note_attachment_put(
    p_note_id TEXT,
    p_attachment_id TEXT,
    p_object_key TEXT,
    p_mime_type TEXT,
    p_size_bytes BIGINT,
    p_provisional BOOLEAN,
    p_attachment_type TEXT
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$

DECLARE
    v_owner UUID := auth.uid();
    v_key TEXT := trim(p_object_key);
    v_expected TEXT;
    v_attachment_id TEXT := trim(p_attachment_id);
    v_note_id TEXT := trim(p_note_id);
    v_mime TEXT := lower(split_part(trim(p_mime_type), ';', 1));
    v_type TEXT := coalesce(nullif(trim(p_attachment_type), ''), 'image');
    v_live_count INTEGER;
    v_user_bytes BIGINT;
    v_existing public.note_attachments%ROWTYPE;
BEGIN
    PERFORM notelikeus_internal.begin_sync_mutation();


    IF v_owner IS NULL THEN
        RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
    END IF;

    -- The same order as the wipe and account-deletion RPCs: note write lock first, quota lock
    -- second. Holding the write lock is what makes `assert_live_owned_note` below and the row
    -- write that follows one serialized decision with note updates and deletes: a concurrent
    -- `apply_note_delete` either commits first (and this sees its tombstone) or runs after this
    -- commits (and its UPDATE sees and soft-deletes the new row).
    PERFORM pg_advisory_xact_lock(hashtextextended('note_sync_write:' || v_owner::text, 0));

    -- Serialise quota accounting per owner. The count and the sum below are read before the
    -- insert, so two concurrent finalizations both saw the same pre-insert totals, both decided
    -- they fit, and together exceeded the limit. The lock is per owner and released at commit,
    -- so contention is bounded to one user's own concurrent uploads.
    PERFORM pg_advisory_xact_lock(hashtextextended('note_attachment_quota:' || v_owner::text, 0));
    IF NOT public.is_valid_attachment_path_id(v_attachment_id)
       OR NOT public.is_valid_attachment_path_id(v_note_id) THEN
        RAISE EXCEPTION 'invalid attachment or note id' USING ERRCODE = '22023';
    END IF;
    IF v_key = '' THEN
        RAISE EXCEPTION 'attachment_id, note_id, and object_key required' USING ERRCODE = '22023';
    END IF;
    IF v_type <> 'image' THEN
        RAISE EXCEPTION 'attachment_type not allowed' USING ERRCODE = '22023';
    END IF;
    IF NOT public.is_allowed_attachment_mime(v_mime) THEN
        RAISE EXCEPTION 'mime type not allowed' USING ERRCODE = '22023';
    END IF;
    IF p_size_bytes IS NULL OR p_size_bytes < 1 OR p_size_bytes > 10485760 THEN
        RAISE EXCEPTION 'size_bytes must be between 1 and 10485760' USING ERRCODE = '22023';
    END IF;

    PERFORM public.assert_live_owned_note(v_note_id);

    v_expected := public.expected_attachment_object_key(v_owner, v_note_id, v_attachment_id);
    IF v_key <> v_expected THEN
        RAISE EXCEPTION 'object_key does not match owner namespace' USING ERRCODE = '22023';
    END IF;

    -- The authoritative terminal-delete gate. It has to be here, holding the conflict row's own
    -- lock, because a DELETE can claim the attachment at any point after the Worker's preflight
    -- said yes -- including while its bytes are being uploaded. Locking the row this INSERT would
    -- conflict on serialises the two: either the claim is already visible here and this returns
    -- terminally_deleted, or this insert commits first and the claim waits and then wins.
    --
    -- Refused as a value rather than an exception on purpose. The Worker has usually written
    -- bytes by now, and it can only safely delete them again if the database says, without
    -- ambiguity, that this identity can never be live -- which an exception, a timeout and an
    -- unreachable database are indistinguishable from.
    SELECT * INTO v_existing
    FROM public.note_attachments
    WHERE owner_id = v_owner
      AND attachment_id = v_attachment_id
    FOR UPDATE;

    IF FOUND AND public.attachment_delete_is_terminal(v_existing) THEN
        -- This is the only non-exception exit after begin_sync_mutation, so it has to disarm the
        -- guard itself. Every other refusal here RAISEs and takes the transaction with it.
        PERFORM notelikeus_internal.end_sync_mutation();
        RETURN jsonb_build_object(
            'allowed', false,
            'reason', 'terminally_deleted',
            'object_key', v_expected
        );
    END IF;

    SELECT count(*) INTO v_live_count
    FROM public.note_attachments
    WHERE owner_id = v_owner
      AND note_id = v_note_id
      AND deleted_at IS NULL
      AND attachment_id <> v_attachment_id;
    IF v_live_count >= 20 THEN
        RAISE EXCEPTION 'too many attachments on note (max 20)' USING ERRCODE = '22023';
    END IF;

    v_user_bytes := notelikeus_internal.attachment_stored_bytes(v_owner, v_attachment_id);
    IF v_user_bytes + p_size_bytes > 209715200 THEN
        RAISE EXCEPTION 'user attachment quota exceeded' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.note_attachments (
        attachment_id,
        owner_id,
        note_id,
        object_key,
        mime_type,
        size_bytes,
        attachment_type,
        deleted_at,
        committed_at
    )
    VALUES (
        v_attachment_id,
        v_owner,
        v_note_id,
        v_key,
        v_mime,
        p_size_bytes,
        v_type,
        NULL,
        -- A legacy upload commits the moment it is stored; a new-protocol upload stays provisional
        -- until the note that references it commits.
        CASE WHEN p_provisional THEN NULL ELSE timezone('utc', now()) END
    )
    ON CONFLICT (owner_id, attachment_id) DO UPDATE
        SET note_id = EXCLUDED.note_id,
            object_key = EXCLUDED.object_key,
            mime_type = EXCLUDED.mime_type,
            size_bytes = EXCLUDED.size_bytes,
            attachment_type = EXCLUDED.attachment_type,
            deleted_at = NULL,
            -- Committed is a one-way door for a row that is already visible.
            committed_at = coalesce(public.note_attachments.committed_at, EXCLUDED.committed_at);

    PERFORM notelikeus_internal.end_sync_mutation();
    RETURN jsonb_build_object(
        'attachment_id', v_attachment_id,
        'note_id', v_note_id,
        'object_key', v_key
    );
END;
$function$;
