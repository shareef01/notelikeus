-- DB-02: attachment metadata is written authoritatively by the Worker, not by the caller.
--
-- `finalize_note_attachment_put` trusted the caller's own `p_size_bytes` and `p_mime_type`. The
-- Worker sends the real byte count and a normalised Content-Type, but an authenticated owner could
-- call the RPC directly with `size_bytes = 1` for a 10 MB image, or rewrite a committed row's
-- metadata after upload. The per-owner 200 MB quota sums `note_attachments.size_bytes`, so an
-- under-reported row lets the account store more R2 bytes than the quota allows, at the operator's
-- cost. Nothing cross-account was reachable; the caller could only lie about their own uploads.
--
-- The bytes are only known to the Worker: R2 is private and only the Worker can write it. A direct
-- SQL/RPC caller cannot prove the size or type of any stored object. The database therefore now
-- accepts authoritative metadata only from the Worker, through a service-role RPC:
--
--   * `public.finalize_note_attachment_put_worker(p_owner_id, ...)` is the new Worker-only entry
--     point. The Worker passes the user id it verified from the bearer token, the actual number of
--     body bytes it received, and the normalised Content-Type it validated. It is granted to
--     `service_role` only, and refuses any other caller even if a later grant is mistakenly added.
--   * It delegates to `notelikeus_internal.finalize_note_attachment_put_core`, which carries the
--     one authoritative body: the same validation, DB-01 lock order (`note_sync_write` then
--     `note_attachment_quota`), terminal-delete gate, quota accounting, provisional/commit
--     semantics and `ON CONFLICT` update as the old user-token finalizer.
--   * The existing seven-argument and six-argument `finalize_note_attachment_put` functions keep
--     their exact signatures and bodies (including the DB-01 lock). Only their EXECUTE grant
--     changes: it is revoked from PUBLIC, anon and authenticated, and granted to service_role, so a
--     rollback only needs to restore the grant and drop the new objects.
--
-- Content claims (`claim_note_attachment_content`) are unchanged and still bind an attachment id
-- to the SHA-256 of its bytes before R2 is written. They never carried size or MIME, and keeping
-- that hash format avoids re-claiming or rewriting existing rows; authoritative size and type now
-- come from the Worker at finalization instead.
--
-- Client and deployment compatibility:
--   * No client calls either finalize RPC. Web, Android and native Rust upload through the Worker
--     HTTP endpoints; the direct finalize calls in the repository are tests and scripts.
--   * Old clients therefore need no change. An old Worker deployed against this schema would get a
--     permission error when it finalizes, so the Worker must be upgraded first.
--   * The new Worker calls the trusted RPC when it is present and falls back to the old
--     user-token RPC only when the database predates this migration (PostgREST PGRST202). It is
--     therefore safe to deploy the Worker before applying this migration; `attachments-worker.yml`
--     has an opt-in, exact-list pending-migration acknowledgement (`allow_pending_migrations:
--     20261220010000`) for that sequence. Deploy the Worker first, then run Supabase CI.
--   * The Worker needs `SUPABASE_SERVICE_ROLE_KEY` for trusted finalization. Without it, on a
--     database with this migration, uploads fail closed with a clear retryable error rather than
--     silently falling back to caller-supplied metadata.
--
-- Rollback (in this order):
--   1. Apply a new migration that restores `GRANT EXECUTE` on both `finalize_note_attachment_put`
--      overloads to `authenticated`, revokes `service_role` where it should not be, and drops
--      `finalize_note_attachment_put_worker` and its core. Existing bodies are untouched. The new
--      Worker keeps working because it falls back when the trusted RPC is absent.
--   2. Roll the Worker back with `wrangler rollback` (or deploy the previous commit). The old
--      Worker uses the restored user-token grant.
-- No table or row changes are involved either way.

/*
 * Authoritative attachment finalization, for an explicit owner.
 *
 * SECURITY INVOKER so the caller's own RLS and table privileges apply; the trusted Worker RPC runs
 * as `service_role` (which bypasses RLS) and passes `p_owner_id` from the bearer token it verified.
 * Every row read and written below is still filtered by that explicit owner, and an authenticated
 * caller can never name an owner other than `auth.uid()`.
 */
CREATE OR REPLACE FUNCTION notelikeus_internal.finalize_note_attachment_put_core(
    p_owner_id UUID,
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
    v_owner UUID := p_owner_id;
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

    -- An authenticated caller may only finalize for themselves. The Worker reaches this as
    -- `service_role`; the migration lanes and tests may reach it as `postgres`.
    IF current_user = 'authenticated' AND v_owner IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    -- DB-01 lock order, unchanged: note write lock first, quota lock second. Holding the write lock
    -- is what makes the note-liveness check below and the row write one serialized decision with
    -- note updates and deletes: a concurrent `apply_note_delete` either commits first (and this
    -- sees its tombstone) or runs after this commits (and its UPDATE sees and soft-deletes the row).
    PERFORM pg_advisory_xact_lock(hashtextextended('note_sync_write:' || v_owner::text, 0));
    -- Serialise quota accounting per owner. The count and the sum below are read before the insert,
    -- so two concurrent finalizations would otherwise both see the same pre-insert totals and
    -- together exceed the limit. Per owner, released at commit, so contention is bounded to one
    -- user's own concurrent uploads.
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

    -- The same note-liveness answer `assert_live_owned_note` gives, but for the explicit owner so
    -- the trusted service-role path (where auth.uid() is NULL) works.
    IF EXISTS (
        SELECT 1 FROM public.note_tombstones
        WHERE owner_id = v_owner AND note_id = v_note_id
    ) THEN
        RAISE EXCEPTION 'note is tombstoned' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.notes
        WHERE owner_id = v_owner AND note_id = v_note_id
    ) THEN
        RAISE EXCEPTION 'note not found' USING ERRCODE = '22023';
    END IF;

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

REVOKE ALL ON FUNCTION notelikeus_internal.finalize_note_attachment_put_core(
    UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION notelikeus_internal.finalize_note_attachment_put_core(
    UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT
) TO service_role;

/*
 * The Worker-only finalization entry point.
 *
 * The Worker authenticates the bearer, derives the user id and object key itself, reads the body
 * under the 10 MB cap, and sends the actual byte length and normalised Content-Type. It calls this
 * with its service-role credential. No user-facing RPC can reach the authoritative body.
 */
CREATE OR REPLACE FUNCTION public.finalize_note_attachment_put_worker(
    p_owner_id UUID,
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
BEGIN
    -- Defence in depth beside the grant: even if a later migration accidentally granted EXECUTE to
    -- another role, only the Worker's service role (or the migration/test owner) may call this.
    IF current_user NOT IN ('service_role', 'postgres') THEN
        RAISE EXCEPTION 'only the attachments Worker service role may finalize uploads'
            USING ERRCODE = '42501';
    END IF;
    RETURN notelikeus_internal.finalize_note_attachment_put_core(
        p_owner_id,
        p_note_id,
        p_attachment_id,
        p_object_key,
        p_mime_type,
        p_size_bytes,
        p_provisional,
        p_attachment_type
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.finalize_note_attachment_put_worker(
    UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_note_attachment_put_worker(
    UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT
) TO service_role;

-- The old user-token finalizers stay in place, with their bodies and signatures untouched, for
-- rollback and for a Worker that has not yet been upgraded. Their EXECUTE grant is the contract:
-- without it a direct authenticated RPC can no longer write authoritative attachment metadata.
REVOKE ALL ON FUNCTION public.finalize_note_attachment_put(TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_note_attachment_put(TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finalize_note_attachment_put(TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, TEXT)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_note_attachment_put(TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT)
    TO service_role;
