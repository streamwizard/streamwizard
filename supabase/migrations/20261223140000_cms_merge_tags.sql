-- CMS: merge one tag into another, live posts included.
--
-- The live copy of a post (cms_content_published) keeps its tags as an array
-- of ids, so deleting a tag leaves its id behind there and the site skips it.
-- This swaps the id in the live copies in the same transaction as the rest of
-- the merge.
--
-- cms_content is locked but never written: no trigger fires, so no post shows
-- "Unpublished changes", and lock_version stays put, so an open editor doesn't
-- report a conflict. snapshot_at and the public "Updated" date don't move
-- either, because nobody edited the text.
--
-- Stored revisions keep the old id. Restoring one leaves the merged tag out,
-- as cms_restore_revision does for every tag that no longer exists.
--
-- Returns [{ before, after }], the public footprints of the live posts that
-- changed, for @repo/cms tagsForChange. Errors use the prefixes from
-- 20261014120200: cms_not_found when either tag is gone, cms_invalid.
CREATE OR REPLACE FUNCTION public.cms_merge_tags(p_source_id uuid, p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_found integer;
  v_posts jsonb;
BEGIN
  IF p_source_id = p_target_id THEN
    RAISE EXCEPTION 'cms_invalid: a tag can''t be merged into itself';
  END IF;

  -- The row lock saving and publishing take. Without it, a publish that already
  -- read the post's tags could write the old id back after this. Posts before
  -- tags, the order a save takes them in.
  PERFORM 1 FROM cms_content c
  WHERE c.id IN (
    SELECT t.content_id FROM cms_content_tags t WHERE t.tag_id = p_source_id
    UNION SELECT p.content_id FROM cms_content_published p WHERE p.tag_ids @> ARRAY[p_source_id]
  )
  ORDER BY c.id
  FOR UPDATE;

  PERFORM 1 FROM cms_tags WHERE id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  IF v_found <> 2 THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  INSERT INTO cms_content_tags (content_id, tag_id)
  SELECT content_id, p_target_id FROM cms_content_tags WHERE tag_id = p_source_id
  ON CONFLICT DO NOTHING;

  WITH affected AS (
    SELECT p.content_id, cms_published_footprint(p) AS before
    FROM cms_content_published p
    WHERE p.tag_ids @> ARRAY[p_source_id]
  ), changed AS (
    UPDATE cms_content_published p
    -- Sorted by id like cms_publish writes them; DISTINCT for a post that had both.
    SET tag_ids = ARRAY(
      SELECT DISTINCT CASE WHEN x = p_source_id THEN p_target_id ELSE x END AS id FROM unnest(p.tag_ids) x ORDER BY id
    )
    FROM affected a
    WHERE p.content_id = a.content_id
    RETURNING p.content_id, a.before, cms_published_footprint(p) AS after
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('before', before, 'after', after) ORDER BY content_id), '[]'::jsonb)
  INTO v_posts
  FROM changed;

  -- Takes the old tag's links with it.
  DELETE FROM cms_tags WHERE id = p_source_id;

  RETURN v_posts;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_merge_tags(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_merge_tags(uuid, uuid) TO service_role;
