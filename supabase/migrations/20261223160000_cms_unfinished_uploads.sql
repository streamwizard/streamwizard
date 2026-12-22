-- CMS images: clean up uploads that were never finished (SW-648).
--
-- An upload starts as a pending row and becomes ready when web-admin confirms
-- the file. A pending row that stays behind is claimed here ('removing')
-- before rest-api deletes its file, so a confirm at the same moment either
-- wins, and the claim passes the row by, or finds no pending row to confirm.
-- The row goes last: a file that couldn't be deleted keeps its row, and the
-- next claim returns it again.

ALTER TABLE public.cms_assets DROP CONSTRAINT cms_assets_status_check;
ALTER TABLE public.cms_assets ADD CONSTRAINT cms_assets_status_check
  CHECK (status IN ('pending', 'ready', 'removing'));

-- Every place that can point at an image: covers, OG images, avatars, inline
-- images of working copies and guide sections, published posts and kept
-- revisions. One list, for the unused images and for the claim below.
CREATE OR REPLACE FUNCTION public.cms_referenced_asset_ids()
RETURNS TABLE (asset_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT cover_asset_id FROM public.cms_content WHERE cover_asset_id IS NOT NULL
  UNION SELECT og_asset_id FROM public.cms_content WHERE og_asset_id IS NOT NULL
  UNION SELECT avatar_asset_id FROM public.cms_authors WHERE avatar_asset_id IS NOT NULL
  UNION SELECT x FROM public.cms_content, LATERAL public.cms_jsonb_asset_ids(body) x
  UNION SELECT x FROM public.cms_guide_sections, LATERAL public.cms_jsonb_asset_ids(body) x
  UNION SELECT k::uuid FROM public.cms_content_published, LATERAL jsonb_object_keys(assets) k
  UNION SELECT x FROM public.cms_revisions, LATERAL public.cms_jsonb_asset_ids(snapshot) x;
$$;

-- Same result as before, with the list moved to the function above.
CREATE OR REPLACE FUNCTION public.cms_unreferenced_assets(p_older_than interval)
RETURNS TABLE (id uuid, key text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT a.id, a.key
  FROM public.cms_assets a
  WHERE a.status = 'ready'
    AND a.created_at < now() - p_older_than
    AND NOT EXISTS (SELECT 1 FROM public.cms_referenced_asset_ids() r WHERE r.asset_id = a.id);
$$;

-- Claims up to p_limit uploads that started more than p_older_than ago and
-- were never confirmed, oldest first, and earlier claims that weren't
-- finished. Never a ready image, nor one that something points at.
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
  UPDATE public.cms_assets target
  SET status = 'removing'
  FROM (
    SELECT a.id
    FROM public.cms_assets a
    WHERE a.status IN ('pending', 'removing')
      AND a.created_at < now() - p_older_than
      AND NOT EXISTS (SELECT 1 FROM public.cms_referenced_asset_ids() r WHERE r.asset_id = a.id)
    ORDER BY a.created_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ) due
  WHERE target.id = due.id
  RETURNING target.id, target.key;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_referenced_asset_ids() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_claim_unfinished_uploads(interval, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_referenced_asset_ids() TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_claim_unfinished_uploads(interval, integer) TO service_role;
