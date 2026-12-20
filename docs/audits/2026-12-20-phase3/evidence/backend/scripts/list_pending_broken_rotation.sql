-- NEGATIVE CONTROL ONLY (disposable stack): pre-DB-03 rotation body that ignores
-- last_attempted_at, so a claimed request with an older requested_at is returned forever.
CREATE OR REPLACE FUNCTION public.list_pending_account_deletions(p_limit INTEGER DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
BEGIN
    PERFORM public.require_service_role();
    RETURN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'owner_id', r.owner_id,
            'auth_user_deleted', r.auth_user_deleted_at IS NOT NULL,
            'settled', r.auth_user_deleted_at IS NOT NULL
                AND r.auth_user_deleted_at < timezone('utc', now()) - interval '2 hours'
        ))
        FROM (
            SELECT * FROM public.account_deletion_requests
            ORDER BY requested_at ASC
            LIMIT v_limit
        ) r
    ), '[]'::jsonb);
END;
$$;
