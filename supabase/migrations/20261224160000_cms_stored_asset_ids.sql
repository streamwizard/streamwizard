-- CMS images: keep the ids of the images in a text next to that text (SW-670).
--
-- "Which images does nothing point at" read the whole JSON of every post,
-- section and saved version, every time. Postgres now works the ids out once,
-- when the JSON is written, and the check reads only those. Generated columns,
-- so no code has to keep them right and none can get them wrong.
--
-- Adding them rewrites the three tables under a lock: saving in web-admin and
-- the scheduler wait until it is done. The public site reads
-- cms_content_published, which isn't touched. The order below is the order
-- a save uses the tables in, so the two can't block each other.

-- The ids cms_jsonb_asset_ids finds, as one sorted list.
CREATE FUNCTION public.cms_asset_id_array(p_value jsonb)
RETURNS uuid[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM public.cms_jsonb_asset_ids(p_value) x;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_asset_id_array(jsonb) FROM public, anon, authenticated;
-- Whoever writes a row computes its ids.
GRANT EXECUTE ON FUNCTION public.cms_asset_id_array(jsonb) TO service_role;

COMMENT ON FUNCTION public.cms_jsonb_asset_ids(jsonb) IS
  'Its answers are stored in cms_content.body_asset_ids, cms_guide_sections.body_asset_ids and cms_revisions.asset_ids. '
  'A migration that changes it has to drop and add those columns again, or images in existing rows can count as unused.';

ALTER TABLE public.cms_content
  ADD COLUMN body_asset_ids uuid[] NOT NULL GENERATED ALWAYS AS (public.cms_asset_id_array(body)) STORED;
ALTER TABLE public.cms_guide_sections
  ADD COLUMN body_asset_ids uuid[] NOT NULL GENERATED ALWAYS AS (public.cms_asset_id_array(body)) STORED;
ALTER TABLE public.cms_revisions
  ADD COLUMN asset_ids uuid[] NOT NULL GENERATED ALWAYS AS (public.cms_asset_id_array(snapshot)) STORED;

-- Rewritten from its definition in 20261223150000. The only change: a version
-- doesn't get body_asset_ids, which follows from the body it already holds.
CREATE OR REPLACE FUNCTION public.cms_content_snapshot(p_content_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT to_jsonb(c)
      - 'status' - 'publish_at' - 'scheduled_by' - 'schedule_error' - 'first_published_at'
      - 'content_updated_at' - 'lock_version' - 'revalidate_tags' - 'created_by' - 'updated_by'
      - 'created_at' - 'updated_at' - 'deleted_at' - 'review_state'
      - 'draft_saved_at' - 'draft_saved_by'
      - 'reviewed_by' - 'reviewed_at'
      - 'body_asset_ids'
    || jsonb_build_object(
      'sections', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'anchor', s.anchor, 'body', s.body, 'body_text', s.body_text) ORDER BY s.position)
        FROM cms_guide_sections s WHERE s.content_id = c.id
      ), '[]'::jsonb),
      'author_ids', coalesce((SELECT jsonb_agg(a.author_id ORDER BY a.position, a.author_id) FROM cms_content_authors a WHERE a.content_id = c.id), '[]'::jsonb),
      'category_ids', coalesce((SELECT jsonb_agg(x.category_id ORDER BY x.category_id) FROM cms_content_categories x WHERE x.content_id = c.id), '[]'::jsonb),
      'tag_ids', coalesce((SELECT jsonb_agg(x.tag_id ORDER BY x.tag_id) FROM cms_content_tags x WHERE x.content_id = c.id), '[]'::jsonb),
      'related_ids', coalesce((SELECT jsonb_agg(x.related_id ORDER BY x.position, x.related_id) FROM cms_related_content x WHERE x.content_id = c.id), '[]'::jsonb)
    )
  FROM cms_content c
  WHERE c.id = p_content_id;
$$;

-- The same list as before (20261223160000), read from the stored ids.
CREATE OR REPLACE FUNCTION public.cms_referenced_asset_ids()
RETURNS TABLE (asset_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT cover_asset_id FROM public.cms_content WHERE cover_asset_id IS NOT NULL
  UNION SELECT og_asset_id FROM public.cms_content WHERE og_asset_id IS NOT NULL
  UNION SELECT avatar_asset_id FROM public.cms_authors WHERE avatar_asset_id IS NOT NULL
  UNION SELECT x FROM public.cms_content, LATERAL unnest(body_asset_ids) x
  UNION SELECT x FROM public.cms_guide_sections, LATERAL unnest(body_asset_ids) x
  UNION SELECT k::uuid FROM public.cms_content_published, LATERAL jsonb_object_keys(assets) k
  UNION SELECT x FROM public.cms_revisions, LATERAL unnest(asset_ids) x;
$$;
