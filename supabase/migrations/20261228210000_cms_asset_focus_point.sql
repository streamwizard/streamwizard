-- CMS images: a focus point, the part that stays in view where an image is
-- cropped (SW-682): on cards, on covers, on share images and on avatars.
--
-- It belongs to the image, so every post that has it shows the same part. Two
-- whole percentages from the top left; 50 and 50 is the middle, which is what
-- every crop showed before.

ALTER TABLE public.cms_assets
  ADD COLUMN focus_x smallint NOT NULL DEFAULT 50,
  ADD COLUMN focus_y smallint NOT NULL DEFAULT 50,
  ADD CONSTRAINT cms_assets_focus_check CHECK (focus_x BETWEEN 0 AND 100 AND focus_y BETWEEN 0 AND 100);

COMMENT ON COLUMN public.cms_assets.focus_x IS
  'With focus_y the part that stays in view when the image is cropped, in percent from the left and the top.';

-- The site reads avatars as anon, column by column.
GRANT SELECT (focus_x, focus_y) ON public.cms_assets TO anon, authenticated;

-- Rewritten from its definition in 20261227190300. New: the focus point. A live
-- post from before this migration gets one on its next write; until then the
-- site takes the middle.
CREATE OR REPLACE FUNCTION public.cms_current_files()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  SELECT coalesce(jsonb_object_agg(e.key, CASE WHEN a.id IS NULL THEN e.value ELSE e.value || jsonb_build_object(
      'key', a.key, 'width', a.width, 'height', a.height, 'mime_type', a.mime_type,
      'focus_x', a.focus_x, 'focus_y', a.focus_y) END), '{}'::jsonb)
  INTO NEW.assets
  FROM jsonb_each(NEW.assets) e
  LEFT JOIN public.cms_assets a ON a.id = e.key::uuid;
  RETURN NEW;
END;
$$;

-- Sets the focus point of an image, in every live post with it at once. Like
-- replacing its file it changes no post: no lock_version moves, so nobody gets
-- a conflict.
--
-- Returns the refreshes it queued, the way cms_merge_tags does: [{ before,
-- after, refresh_id }]. The one of p_cache_tags has no post, and is only there
-- when the image is an avatar. A live post is only in it when it crops the
-- image: one in a text is shown whole. Empty when nothing changed.
CREATE FUNCTION public.cms_set_asset_focus(p_id uuid, p_x integer, p_y integer, p_cache_tags text[])
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_names jsonb := '[]'::jsonb;
BEGIN
  -- Before anything else: a post that is being published right now is finished
  -- first, or waits. Without it, that one could keep the old point.
  LOCK TABLE public.cms_content_published IN EXCLUSIVE MODE;

  UPDATE public.cms_assets a SET focus_x = p_x, focus_y = p_y
  WHERE a.id = p_id AND a.status = 'ready' AND (a.focus_x, a.focus_y) IS DISTINCT FROM (p_x, p_y);
  IF NOT FOUND THEN
    PERFORM 1 FROM public.cms_assets a WHERE a.id = p_id AND a.status = 'ready';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;
    RETURN '[]'::jsonb;
  END IF;

  -- cms_current_files fills in the new point.
  UPDATE public.cms_content_published SET assets = assets WHERE assets ? p_id::text;

  IF EXISTS (SELECT 1 FROM public.cms_authors a WHERE a.avatar_asset_id = p_id) THEN
    v_names := jsonb_build_array(jsonb_build_object(
      'before', NULL, 'after', NULL, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, 'stale')));
  END IF;

  RETURN v_names || (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'before', live.footprint, 'after', live.footprint,
      'refresh_id', public.cms_queue_refresh(live.footprint, live.footprint)
    )), '[]'::jsonb)
    FROM (
      SELECT public.cms_published_footprint(p) || jsonb_build_object('slug', p.slug) AS footprint
      FROM public.cms_content_published p
      WHERE p_id::text IN (p.cover->>'asset_id', p.og_image->>'asset_id')
      ORDER BY p.content_id
    ) live
  );
END;
$$;

-- Rewritten from its definition in 20261227190300. New: what happens to the
-- focus point. A file of the same shape is most often the same picture again,
-- larger or touched up, and then the point still fits. In a file of another
-- shape the same percentages are another part of the picture, so it goes back
-- to the middle.
CREATE OR REPLACE FUNCTION public.cms_replace_asset(p_asset_id uuid, p_upload_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old public.cms_assets;
  v_new public.cms_assets;
  v_same_shape boolean;
BEGIN
  -- Before anything else: a post that is being published right now is finished
  -- first, or waits. Reading isn't held up.
  LOCK TABLE public.cms_content_published IN EXCLUSIVE MODE;

  SELECT * INTO v_old FROM public.cms_assets WHERE id = p_asset_id AND status = 'ready' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.cms_replaced_files WHERE upload_id = p_upload_id AND asset_id = p_asset_id
  ) THEN
    -- Its key moves to the image, and is unique.
    DELETE FROM public.cms_assets WHERE id = p_upload_id AND status = 'pending' RETURNING * INTO v_new;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;

    -- Within 1%: sizes are whole pixels. Not known counts as another shape.
    v_same_shape := coalesce(
      abs((v_new.width::numeric * v_old.height) / (v_old.width::numeric * v_new.height) - 1) <= 0.01, false);

    INSERT INTO public.cms_replaced_files (upload_id, asset_id, key) VALUES (p_upload_id, p_asset_id, v_old.key);
    UPDATE public.cms_assets SET
      key = v_new.key,
      mime_type = v_new.mime_type,
      size_bytes = v_new.size_bytes,
      width = v_new.width,
      height = v_new.height,
      original_name = v_new.original_name,
      fingerprint = v_new.fingerprint,
      focus_x = CASE WHEN v_same_shape THEN focus_x ELSE 50 END,
      focus_y = CASE WHEN v_same_shape THEN focus_y ELSE 50 END
    WHERE id = p_asset_id;
    -- cms_current_files fills in the new file.
    UPDATE public.cms_content_published SET assets = assets WHERE assets ? p_asset_id::text;
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'footprint', live.footprint, 'refresh_id', public.cms_queue_refresh(live.footprint, live.footprint)
    )), '[]'::jsonb)
    FROM (
      SELECT public.cms_published_footprint(p) || jsonb_build_object('slug', p.slug) AS footprint
      FROM public.cms_content_published p
      WHERE p.assets ? p_asset_id::text
      ORDER BY p.content_id
    ) live
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_set_asset_focus(uuid, integer, integer, text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_set_asset_focus(uuid, integer, integer, text[]) TO service_role;
