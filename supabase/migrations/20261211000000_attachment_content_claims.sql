-- Attachment content identity (AUD-06).
--
-- An attachment id names one image, forever. Until now nothing recorded *which bytes* that was: two
-- PUTs of the same id could both pass the Worker's preflight, write different bytes to the same R2
-- key, and finalize in either order, because `finalize_note_attachment_put` overwrites size and mime
-- type ON CONFLICT. The row could then describe one upload while R2 held the other.
--
-- The first upload of an id now claims the SHA-256 of its bytes here, before the Worker writes them
-- to R2. A later upload of the same id with the same hash is a retry and goes ahead; one with a
-- different hash is refused before a byte is written, so the R2 object for an id can only ever hold
-- the claimed content. Concurrent claims are decided by the primary key: one INSERT wins, the other
-- reads the winner's hash.
--
-- Compatibility: nothing existing changes. Workers that predate this never call the claim and keep
-- the old behaviour; rows uploaded before this have no claim, and the first upload after it claims.
-- Deploy order: this migration before the Worker that calls it (the Worker falls back to the old
-- behaviour, with a warning, if the function is missing).

CREATE TABLE public.note_attachment_content_claims (
    owner_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    CONSTRAINT note_attachment_content_claims_pkey PRIMARY KEY (owner_id, attachment_id),
    CONSTRAINT note_attachment_content_claims_sha256_hex CHECK (content_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX note_attachment_content_claims_owner_note_idx
    ON public.note_attachment_content_claims (owner_id, note_id);

COMMENT ON TABLE public.note_attachment_content_claims IS
    'SHA-256 of the bytes each attachment id was first uploaded with (AUD-06). Written only by '
    'claim_note_attachment_content; no role reads or writes it directly.';

-- RLS on, no policies, no grants: only the definer function below reaches it.
ALTER TABLE public.note_attachment_content_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.note_attachment_content_claims FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION notelikeus_internal.attachment_claims_per_note_limit()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 200 $$;

/*
 * Claims `p_content_sha256` as the content of the caller's attachment `p_attachment_id`.
 *
 * Answers, as values (the Worker must tell them apart without guessing):
 *   {allowed: true,  content_sha256}                       first claim, or the same hash again
 *   {allowed: false, reason: 'content_conflict', content_sha256: <claimed>}
 *   {allowed: false, reason: 'terminally_deleted'}         the id was deleted for good
 *   {allowed: false, reason: 'invalid'}                    malformed ids or hash
 *   {allowed: false, reason: 'too_many'}                   the note has too many claims
 * and raises for an unauthenticated caller or a note the caller does not own.
 *
 * SECURITY DEFINER because the claim must not be writable or deletable by the account it binds;
 * the owner is always auth.uid(), never an argument.
 */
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
        IF (
            SELECT count(*) FROM public.note_attachment_content_claims
            WHERE owner_id = v_owner AND note_id = v_note_id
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
