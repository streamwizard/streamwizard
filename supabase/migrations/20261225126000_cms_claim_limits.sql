-- CMS: a claim never takes more rows than its limit (SW-707).
--
-- Both functions picked their rows in a subquery with a limit, inside the
-- UPDATE. Postgres may run such a subquery once per row of the table. Each time
-- it passes the rows that were just updated by and picks the next ones, so more
-- are claimed than asked for. MATERIALIZED makes it run once.
--
-- cms_claim_due_scheduled and cms_trash_empty_drafts loop over their rows, and
-- claim_platform_events has them in a WITH already: their limits hold.

-- Rewritten from its definition in 20261223160000. New: the WITH.
CREATE OR REPLACE FUNCTION public.cms_claim_unfinished_uploads(p_older_than interval, p_limit integer)
RETURNS TABLE (id uuid, key text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Usually there is nothing to do: skip reading every post and revision.
  IF NOT EXISTS (
    SELECT 1 FROM public.cms_assets a
    WHERE a.status IN ('pending', 'removing') AND a.created_at < now() - p_older_than
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH due AS MATERIALIZED (
    SELECT a.id
    FROM public.cms_assets a
    WHERE a.status IN ('pending', 'removing')
      AND a.created_at < now() - p_older_than
      AND NOT EXISTS (SELECT 1 FROM public.cms_referenced_asset_ids() r WHERE r.asset_id = a.id)
    ORDER BY a.created_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.cms_assets target
  SET status = 'removing'
  FROM due
  WHERE target.id = due.id
  RETURNING target.id, target.key;
END;
$$;

-- Rewritten from its definition in 20261014120400, with the same change.
CREATE OR REPLACE FUNCTION public.cms_claim_revalidations(p_limit integer, p_lease_seconds integer)
RETURNS SETOF public.cms_revalidate_queue
LANGUAGE sql
SET search_path = public
AS $$
  WITH due AS MATERIALIZED (
    SELECT id FROM cms_revalidate_queue
    WHERE next_attempt_at <= now()
    ORDER BY next_attempt_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE cms_revalidate_queue q
  SET attempts = q.attempts + 1, next_attempt_at = now() + make_interval(secs => p_lease_seconds)
  FROM due
  WHERE q.id = due.id
  RETURNING q.*;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_claim_unfinished_uploads(interval, integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_claim_revalidations(integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_claim_unfinished_uploads(interval, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_claim_revalidations(integer, integer) TO service_role;
