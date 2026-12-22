-- CMS images: show where an image is used, and delete one that only old
-- versions use (SW-682).
--
-- cms_asset_places is now the one list of every place that can point at an
-- image. The media library shows it, and cms_referenced_asset_ids, which
-- decides what may be deleted, is made from it. So "used in" and "safe to
-- delete" can't say different things.

-- One row per image and place. The ids come from the stored columns
-- (20261224160000), and a live post's from the images it was published with.
CREATE FUNCTION public.cms_asset_places()
RETURNS TABLE (asset_id uuid, place text, content_id uuid, author_id uuid, section_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT cover_asset_id, 'cover', id, NULL::uuid, NULL::uuid FROM public.cms_content WHERE cover_asset_id IS NOT NULL
  UNION ALL SELECT og_asset_id, 'share_image', id, NULL, NULL FROM public.cms_content WHERE og_asset_id IS NOT NULL
  UNION ALL SELECT x, 'text', id, NULL, NULL FROM public.cms_content, LATERAL unnest(body_asset_ids) x
  UNION ALL SELECT x, 'section', content_id, NULL, id FROM public.cms_guide_sections, LATERAL unnest(body_asset_ids) x
  UNION ALL SELECT k::uuid, 'live', content_id, NULL, NULL FROM public.cms_content_published, LATERAL jsonb_object_keys(assets) k
  UNION ALL SELECT x, 'version', content_id, NULL, NULL FROM public.cms_revisions, LATERAL unnest(asset_ids) x
  UNION ALL SELECT avatar_asset_id, 'avatar', NULL, id, NULL FROM public.cms_authors WHERE avatar_asset_id IS NOT NULL;
$$;

COMMENT ON FUNCTION public.cms_asset_places() IS
  'Every place that can point at an image. A new column or table that holds an image id has to be added here: '
  'an image that is not in this list counts as unused and can be deleted.';

-- The same ids as before (20261224160000).
CREATE OR REPLACE FUNCTION public.cms_referenced_asset_ids()
RETURNS TABLE (asset_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT DISTINCT p.asset_id FROM public.cms_asset_places() p;
$$;

-- Where these images are used, one row per image and post or author. Posts in
-- the trash and deleted authors are in it too: they can come back.
-- used_by is the post's or the author's id; type says which ('author', or the
-- post's type). status is the post's, and empty for an author. versions is how
-- many saved versions hold the image.
CREATE FUNCTION public.cms_asset_usage(p_asset_ids uuid[])
RETURNS TABLE (
  asset_id uuid,
  used_by uuid,
  type text,
  title text,
  status text,
  deleted boolean,
  places text[],
  sections text[],
  versions integer
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT p.asset_id, coalesce(p.content_id, p.author_id),
    coalesce(c.type, 'author'), coalesce(c.title, a.name), coalesce(c.status, ''),
    coalesce(c.deleted_at, a.deleted_at) IS NOT NULL,
    array_agg(DISTINCT p.place),
    coalesce(array_agg(s.title ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '{}'),
    count(*) FILTER (WHERE p.place = 'version')::integer
  FROM public.cms_asset_places() p
  LEFT JOIN public.cms_content c ON c.id = p.content_id
  LEFT JOIN public.cms_authors a ON a.id = p.author_id
  LEFT JOIN public.cms_guide_sections s ON s.id = p.section_id
  WHERE p.asset_id = ANY (p_asset_ids)
  GROUP BY p.asset_id, p.content_id, p.author_id, c.id, a.id;
$$;

-- Deletes an image that nothing but saved versions uses, and returns its key.
-- Null when the image isn't there any more. Restoring such a version leaves the
-- image out (cms_save_draft).
CREATE FUNCTION public.cms_delete_asset_from_versions(p_asset_id uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_key text;
BEGIN
  -- For the trigger below, and only for this image and this transaction.
  PERFORM set_config('cms.delete_from_versions', p_asset_id::text, true);
  DELETE FROM public.cms_assets WHERE id = p_asset_id AND status = 'ready' RETURNING key INTO v_key;
  PERFORM set_config('cms.delete_from_versions', '', true);
  RETURN v_key;
END;
$$;

-- Rewritten from its definition in 20261224120000. New: saved versions don't
-- count for a delete by the function above.
CREATE OR REPLACE FUNCTION public.cms_refuse_used_asset_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.cms_asset_places() p
    WHERE p.asset_id = OLD.id
      AND (p.place <> 'version' OR current_setting('cms.delete_from_versions', true) IS DISTINCT FROM OLD.id::text)
  ) THEN
    RAISE EXCEPTION 'cms_invalid: this image is still used';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_asset_places() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_asset_usage(uuid[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_delete_asset_from_versions(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_asset_places() TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_asset_usage(uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_delete_asset_from_versions(uuid) TO service_role;
