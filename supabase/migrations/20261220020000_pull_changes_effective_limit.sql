-- DB-04: `pull_changes` normalises its page limit and reports `has_more` against that limit.
--
-- The previous definition read `LIMIT GREATEST(p_limit, 1)` but compared `has_more` with the raw
-- `p_limit`. PostgreSQL ignores NULL in `GREATEST`, so a caller passing `p_limit => null` got one
-- change (not an unbounded page) and `has_more: null` -- an ambiguous answer where clients expect a
-- boolean. A zero or negative limit likewise mixed the clamped page size with the raw value.
--
-- This follows `fetch_snapshot_page` (20261106000000) and the sweep RPCs: `p_limit` defaults to
-- 100, is clamped to 1..1000, and the same effective value is used for the `LIMIT` and for
-- `has_more`. Every existing positive limit (1..1000) behaves exactly as before: no client passes
-- null, zero, negative or more than 1000 (web uses 100, Rust 100, the tests 1/100).
--
-- Signature, return shape, NL003 account-deletion fence and `wipe_generation` are unchanged.
--
-- Rollback: restore `pull_changes` from 20261102010000_account_deletion.sql. No data changes.

CREATE OR REPLACE FUNCTION public.pull_changes(
    p_after_revision BIGINT DEFAULT 0,
    p_limit INTEGER DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_owner UUID := auth.uid();
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 100), 1000));
BEGIN
    PERFORM notelikeus_internal.assert_account_not_deleted(v_owner);
    RETURN (
        WITH combined AS (
            SELECT revision, public.note_row_to_json(n.*) AS change
            FROM public.notes n
            WHERE n.owner_id = v_owner AND n.revision > COALESCE(p_after_revision, 0)
            UNION ALL
            SELECT revision, public.tombstone_row_to_json(t.*) AS change
            FROM public.note_tombstones t
            WHERE t.owner_id = v_owner AND t.revision > COALESCE(p_after_revision, 0)
        ),
        limited AS (
            SELECT change, revision
            FROM combined
            ORDER BY revision ASC
            LIMIT v_limit
        ),
        totals AS (
            SELECT count(*) AS total FROM combined
        )
        SELECT jsonb_build_object(
            'changes',
            COALESCE((SELECT jsonb_agg(change ORDER BY revision ASC) FROM limited), '[]'::jsonb),
            'has_more',
            (SELECT total > v_limit FROM totals),
            'wipe_generation',
            COALESCE((
                SELECT s.wipe_generation FROM public.account_sync_state s WHERE s.owner_id = v_owner
            ), 0)
        )
    );
END;
$$;
