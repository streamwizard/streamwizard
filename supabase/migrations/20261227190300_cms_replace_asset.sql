-- CMS images: replace the picture everywhere at once (SW-682).
--
-- An image keeps its id and gets another file. Posts, versions and authors
-- point at the id, so none of them changes: no lock_version moves, nobody who
-- has a post open gets a conflict, and the alt texts stay.
--
-- The new file always has a key of its own. Browsers and the CDN keep a file
-- for a year, so the old key can never get other contents. The old file stays
-- for a while too: cached pages, share cards and open editors still ask for it.
-- cms_replaced_files remembers it until rest-api deletes it.

CREATE TABLE public.cms_replaced_files (
  -- The upload the new file came in with. Asking for the same replacement again
  -- (the answer got lost, a second click) finds this row and does nothing.
  upload_id uuid NOT NULL,
  -- No foreign key: when the image itself is deleted, this file still has to go.
  asset_id uuid NOT NULL,
  -- The old file.
  key text NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cms_replaced_files_pkey PRIMARY KEY (upload_id),
  CONSTRAINT cms_replaced_files_key_key UNIQUE (key),
  CONSTRAINT cms_replaced_files_key_check CHECK (key LIKE 'cms/%')
);
ALTER TABLE public.cms_replaced_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_replaced_files FROM anon, authenticated;
GRANT ALL ON public.cms_replaced_files TO service_role;
COMMENT ON TABLE public.cms_replaced_files IS
  'Files of CMS images that were replaced, until rest-api deletes them. Service role only: RLS on, no policies.';

-- A live post carries its images' files, so the public page is one read. This
-- fills them in from cms_assets on every write, right before the row is stored:
-- a post that is published while its image is being replaced can't bring the old
-- file back. The alt text stays the published one.
CREATE FUNCTION public.cms_current_files()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  SELECT coalesce(jsonb_object_agg(e.key, CASE WHEN a.id IS NULL THEN e.value ELSE e.value || jsonb_build_object(
      'key', a.key, 'width', a.width, 'height', a.height, 'mime_type', a.mime_type) END), '{}'::jsonb)
  INTO NEW.assets
  FROM jsonb_each(NEW.assets) e
  LEFT JOIN public.cms_assets a ON a.id = e.key::uuid;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cms_content_published_current_files
  BEFORE INSERT OR UPDATE OF assets ON public.cms_content_published
  FOR EACH ROW EXECUTE FUNCTION public.cms_current_files();

-- Gives an image the file of a finished upload. The caller has checked that
-- file. Returns every live post with the image, with the refresh queued for it:
-- [{ footprint, refresh_id }].
CREATE FUNCTION public.cms_replace_asset(p_asset_id uuid, p_upload_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old public.cms_assets;
  v_new public.cms_assets;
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

    INSERT INTO public.cms_replaced_files (upload_id, asset_id, key) VALUES (p_upload_id, p_asset_id, v_old.key);
    UPDATE public.cms_assets SET
      key = v_new.key,
      mime_type = v_new.mime_type,
      size_bytes = v_new.size_bytes,
      width = v_new.width,
      height = v_new.height,
      original_name = v_new.original_name,
      fingerprint = v_new.fingerprint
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

-- Old files that were replaced more than p_older_than ago, the oldest first. A
-- key that is in use is never in it, whatever happened.
CREATE FUNCTION public.cms_replaced_files_to_delete(p_older_than interval, p_limit integer)
RETURNS TABLE (id uuid, key text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT f.upload_id, f.key
  FROM public.cms_replaced_files f
  WHERE f.replaced_at < now() - p_older_than
    AND NOT EXISTS (SELECT 1 FROM public.cms_assets a WHERE a.key = f.key)
    AND NOT EXISTS (
      SELECT 1 FROM public.cms_content_published p, LATERAL jsonb_each(p.assets) e WHERE e.value->>'key' = f.key
    )
  ORDER BY f.replaced_at
  LIMIT p_limit;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_current_files() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_replace_asset(uuid, uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_replaced_files_to_delete(interval, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_replace_asset(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_replaced_files_to_delete(interval, integer) TO service_role;
