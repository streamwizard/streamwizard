-- CMS: categories, tags, authors and alt texts always get their cache refresh
-- too (SW-698).
--
-- Publishing queues its refresh in the same transaction since 20261225125000.
-- These changes still told the site afterwards, so a restart in between left
-- the old names up until the cache ran out, up to an hour. Now the change and
-- a row in cms_revalidate_queue are saved together, and web-admin deletes the
-- row once the site confirms.
--
-- They belong to no post, so the row has cache tags instead of footprints.
-- web-admin passes them in (p_cache_tags): their names stay in @repo/cms.
--
-- A save that changes nothing writes nothing and queues nothing. Its
-- refresh_id is null.

-- Queues a refresh of these cache tags and returns the row's id. Null without tags.
CREATE FUNCTION public.cms_queue_cache_tags(p_cache_tags text[], p_mode text)
RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.cms_revalidate_queue (tags, mode, next_attempt_at)
  SELECT p_cache_tags, p_mode, now() + interval '30 seconds'
  WHERE cardinality(p_cache_tags) > 0
  RETURNING id;
$$;

-- Saves a category, a new one without p_id. Returns { id, refresh_id }.
-- cms_not_found when it is gone.
CREATE FUNCTION public.cms_save_category(
  p_slug text,
  p_name text,
  p_position integer,
  p_cache_tags text[],
  p_id uuid DEFAULT NULL,
  p_description text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid := p_id;
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO public.cms_categories (slug, name, description, position)
    VALUES (p_slug, p_name, p_description, p_position)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cms_categories c
    SET slug = p_slug, name = p_name, description = p_description, position = p_position
    WHERE c.id = p_id
      AND (c.slug, c.name, c.description, c.position) IS DISTINCT FROM (p_slug, p_name, p_description, p_position);
    IF NOT FOUND THEN
      PERFORM 1 FROM public.cms_categories c WHERE c.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'cms_not_found';
      END IF;
      RETURN jsonb_build_object('id', p_id, 'refresh_id', NULL);
    END IF;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, 'stale'));
END;
$$;

-- The same for a tag.
CREATE FUNCTION public.cms_save_tag(p_slug text, p_name text, p_cache_tags text[], p_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid := p_id;
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO public.cms_tags (slug, name) VALUES (p_slug, p_name) RETURNING id INTO v_id;
  ELSE
    UPDATE public.cms_tags t SET slug = p_slug, name = p_name
    WHERE t.id = p_id AND (t.slug, t.name) IS DISTINCT FROM (p_slug, p_name);
    IF NOT FOUND THEN
      PERFORM 1 FROM public.cms_tags t WHERE t.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'cms_not_found';
      END IF;
      RETURN jsonb_build_object('id', p_id, 'refresh_id', NULL);
    END IF;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, 'stale'));
END;
$$;

-- Deletes a category or a tag, and its links to posts with it. Returns the id
-- of the queued refresh, or null when it was gone already.
CREATE FUNCTION public.cms_delete_category(p_id uuid, p_cache_tags text[])
RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
  WITH gone AS (DELETE FROM public.cms_categories WHERE id = p_id RETURNING id)
  SELECT public.cms_queue_cache_tags(p_cache_tags, 'immediate') FROM gone;
$$;

CREATE FUNCTION public.cms_delete_tag(p_id uuid, p_cache_tags text[])
RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
  WITH gone AS (DELETE FROM public.cms_tags WHERE id = p_id RETURNING id)
  SELECT public.cms_queue_cache_tags(p_cache_tags, 'immediate') FROM gone;
$$;

-- Saves an author, a new one without p_id. Returns { id, refresh_id }.
-- cms_not_found when they are gone.
CREATE FUNCTION public.cms_save_author(
  p_slug text,
  p_name text,
  p_social_links jsonb,
  p_cache_tags text[],
  p_id uuid DEFAULT NULL,
  p_role_title text DEFAULT NULL,
  p_bio text DEFAULT NULL,
  p_avatar_asset_id uuid DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid := p_id;
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO public.cms_authors (slug, name, role_title, bio, avatar_asset_id, social_links, user_id)
    VALUES (p_slug, p_name, p_role_title, p_bio, p_avatar_asset_id, p_social_links, p_user_id)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cms_authors a
    SET slug = p_slug, name = p_name, role_title = p_role_title, bio = p_bio,
      avatar_asset_id = p_avatar_asset_id, social_links = p_social_links, user_id = p_user_id
    WHERE a.id = p_id
      AND (a.slug, a.name, a.role_title, a.bio, a.avatar_asset_id, a.social_links, a.user_id)
        IS DISTINCT FROM (p_slug, p_name, p_role_title, p_bio, p_avatar_asset_id, p_social_links, p_user_id);
    IF NOT FOUND THEN
      PERFORM 1 FROM public.cms_authors a WHERE a.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'cms_not_found';
      END IF;
      RETURN jsonb_build_object('id', p_id, 'refresh_id', NULL);
    END IF;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, 'stale'));
END;
$$;

-- Deletes an author (their posts keep the credit) or brings them back. Returns
-- the id of the queued refresh, or null when they already were.
CREATE FUNCTION public.cms_set_author_deleted(p_id uuid, p_deleted boolean, p_cache_tags text[])
RETURNS bigint
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.cms_authors a SET deleted_at = CASE WHEN p_deleted THEN now() END
  WHERE a.id = p_id AND (a.deleted_at IS NOT NULL) <> p_deleted;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.cms_authors a WHERE a.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;
    RETURN NULL;
  END IF;
  RETURN public.cms_queue_cache_tags(p_cache_tags, CASE WHEN p_deleted THEN 'immediate' ELSE 'stale' END);
END;
$$;

-- Changes the alt text of an image. Returns the id of the queued refresh, or
-- null when nothing changed.
CREATE FUNCTION public.cms_set_asset_alt(p_id uuid, p_alt text, p_decorative boolean, p_cache_tags text[])
RETURNS bigint
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.cms_assets a SET alt = p_alt, is_decorative = p_decorative
  WHERE a.id = p_id AND (a.alt, a.is_decorative) IS DISTINCT FROM (p_alt, p_decorative);
  IF NOT FOUND THEN
    PERFORM 1 FROM public.cms_assets a WHERE a.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;
    RETURN NULL;
  END IF;
  RETURN public.cms_queue_cache_tags(p_cache_tags, 'stale');
END;
$$;

-- Rewritten from its definition in 20261223140000. New: p_cache_tags, and a
-- queued refresh (refresh_id) with every entry. The first entry is that of the
-- tag names, without a post: { before: null, after: null, refresh_id }. The
-- release before this one leaves p_cache_tags out and reads the rest as before.
DROP FUNCTION public.cms_merge_tags(uuid, uuid);
CREATE FUNCTION public.cms_merge_tags(p_source_id uuid, p_target_id uuid, p_cache_tags text[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_found integer;
  v_posts jsonb;
  v_names bigint;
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

  -- First, so the retry job gets to the names before the posts.
  v_names := cms_queue_cache_tags(p_cache_tags, 'immediate');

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
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('before', before, 'after', after, 'refresh_id', cms_queue_refresh(before, after))
      ORDER BY content_id
    ),
    '[]'::jsonb
  )
  INTO v_posts
  FROM changed;

  -- Takes the old tag's links with it.
  DELETE FROM cms_tags WHERE id = p_source_id;

  IF v_names IS NOT NULL THEN
    v_posts := jsonb_build_array(jsonb_build_object('before', NULL, 'after', NULL, 'refresh_id', v_names)) || v_posts;
  END IF;
  RETURN v_posts;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_queue_cache_tags(text[], text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_save_category(text, text, integer, text[], uuid, text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_save_tag(text, text, text[], uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_delete_category(uuid, text[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_delete_tag(uuid, text[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_save_author(text, text, jsonb, text[], uuid, text, text, uuid, uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_set_author_deleted(uuid, boolean, text[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_set_asset_alt(uuid, text, boolean, text[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_merge_tags(uuid, uuid, text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_queue_cache_tags(text[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_save_category(text, text, integer, text[], uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_save_tag(text, text, text[], uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_delete_category(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_delete_tag(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_save_author(text, text, jsonb, text[], uuid, text, text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_set_author_deleted(uuid, boolean, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_set_asset_alt(uuid, text, boolean, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_merge_tags(uuid, uuid, text[]) TO service_role;
