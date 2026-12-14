-- Attachment content claims: count only claims that still matter, and drop a claim with its row.
--
-- 20261211000000_attachment_content_claims capped claims per note by counting every claim, so a
-- note whose pictures were replaced over time could be locked out by claims for pictures deleted
-- for good. This replaces claim_note_attachment_content so a claim whose attachment is terminally
-- deleted no longer counts, and adds a trigger so a purged attachment row takes its claim with it.
--
-- A separate migration, not an edit of 20261211000000: that one is on main and may already be
-- applied somewhere, and an applied migration is never re-run. CREATE OR REPLACE and the trigger
-- give the same end state either way.
--
-- Deploy order is unchanged: migrations before the Worker that calls the claim. The Worker refuses
-- new uploads when the function is missing, unless the legacy override is explicitly enabled.

CREATE OR REPLACE FUNCTION public.claim_note_attachment_content(
    p_note_id TEXT,
    p_attachment_id TEXT,
    p_content_sha256 TEXT
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
    v_owner UUID := auth.uid();
    v_note_id TEXT := trim(coalesce(p_note_id, ''));
    v_attachment_id TEXT := trim(coalesce(p_attachment_id, ''));
    v_hash TEXT := lower(trim(coalesce(p_content_sha256, '')));
    v_row public.note_attachments%ROWTYPE;
    v_claimed TEXT;
BEGIN
    IF v_owner IS NULL THEN
        RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
    END IF;
    IF NOT public.is_valid_attachment_path_id(v_note_id)
       OR NOT public.is_valid_attachment_path_id(v_attachment_id)
       OR v_hash !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('allowed', false, 'reason', 'invalid');
    END IF;

    PERFORM public.assert_live_owned_note(v_note_id);

    SELECT * INTO v_row
    FROM public.note_attachments
    WHERE owner_id = v_owner AND attachment_id = v_attachment_id;
    IF FOUND AND public.attachment_delete_is_terminal(v_row) THEN
        RETURN jsonb_build_object('allowed', false, 'reason', 'terminally_deleted');
    END IF;

    SELECT content_sha256 INTO v_claimed
    FROM public.note_attachment_content_claims
    WHERE owner_id = v_owner AND attachment_id = v_attachment_id;

    IF NOT FOUND THEN
        -- Only claims that can still matter count: a picture deleted for good no longer holds a
        -- slot, so a note whose pictures are replaced over time is never locked out. (Purged rows
        -- take their claim with them; see the trigger below.)
        IF (
            SELECT count(*) FROM public.note_attachment_content_claims c
            WHERE c.owner_id = v_owner AND c.note_id = v_note_id
              AND NOT EXISTS (
                  SELECT 1 FROM public.note_attachments a
                  WHERE a.owner_id = c.owner_id AND a.attachment_id = c.attachment_id
                    AND public.attachment_delete_is_terminal(a)
              )
        ) >= notelikeus_internal.attachment_claims_per_note_limit() THEN
            RETURN jsonb_build_object('allowed', false, 'reason', 'too_many');
        END IF;
        -- A concurrent claim of the same id waits here on the primary key and then does nothing;
        -- the SELECT after it (a new snapshot under READ COMMITTED) reads whichever hash won.
        INSERT INTO public.note_attachment_content_claims (owner_id, attachment_id, note_id, content_sha256)
        VALUES (v_owner, v_attachment_id, v_note_id, v_hash)
        ON CONFLICT (owner_id, attachment_id) DO NOTHING;
        SELECT content_sha256 INTO v_claimed
        FROM public.note_attachment_content_claims
        WHERE owner_id = v_owner AND attachment_id = v_attachment_id;
    END IF;

    IF v_claimed <> v_hash THEN
        RETURN jsonb_build_object(
            'allowed', false,
            'reason', 'content_conflict',
            'content_sha256', v_claimed
        );
    END IF;
    RETURN jsonb_build_object('allowed', true, 'content_sha256', v_hash);
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_note_attachment_content(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_note_attachment_content(TEXT, TEXT, TEXT) TO authenticated;

-- A purged attachment row takes its claim with it, so claims never outlive the metadata they guard
-- and cannot accumulate against a note.
CREATE OR REPLACE FUNCTION notelikeus_internal.drop_attachment_content_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
    DELETE FROM public.note_attachment_content_claims
    WHERE owner_id = OLD.owner_id AND attachment_id = OLD.attachment_id;
    RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION notelikeus_internal.drop_attachment_content_claim() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER note_attachments_drop_content_claim
    AFTER DELETE ON public.note_attachments
    FOR EACH ROW EXECUTE FUNCTION notelikeus_internal.drop_attachment_content_claim();
