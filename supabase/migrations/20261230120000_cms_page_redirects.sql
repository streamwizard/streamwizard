-- CMS: old addresses of author and category pages (SW-711).
--
-- A new slug left the old address on a 404. Posts have had redirects for that
-- since cms_slug_redirects; this does the same for authors and categories, with
-- the same rules: a row points at the author or category and not at a slug, so
-- there are no chains, and an address that is in use never redirects.
--
-- Triggers write the rows, so it doesn't matter which function or which
-- release of web-admin makes the change.

CREATE TABLE public.cms_page_redirects (
  type text NOT NULL,
  old_slug text NOT NULL,
  author_id uuid REFERENCES public.cms_authors(id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.cms_categories(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cms_page_redirects_pkey PRIMARY KEY (type, old_slug),
  CONSTRAINT cms_page_redirects_type_check CHECK (type IN ('author', 'category')),
  CONSTRAINT cms_page_redirects_target_check CHECK (
    (type = 'author') = (author_id IS NOT NULL) AND (type = 'category') = (category_id IS NOT NULL)
  )
);
CREATE INDEX cms_page_redirects_author_id_idx ON public.cms_page_redirects (author_id) WHERE author_id IS NOT NULL;
CREATE INDEX cms_page_redirects_category_id_idx ON public.cms_page_redirects (category_id) WHERE category_id IS NOT NULL;

-- Runs on both tables, with the type as its argument. Categories have no
-- deleted_at, hence the jsonb.
CREATE FUNCTION public.cms_keep_page_address()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_type text := TG_ARGV[0];
  -- The address of the page before and after. Null: there was or is no page.
  v_was text := CASE WHEN TG_OP = 'UPDATE' AND to_jsonb(OLD)->>'deleted_at' IS NULL THEN OLD.slug END;
  v_is text := CASE WHEN to_jsonb(NEW)->>'deleted_at' IS NULL THEN NEW.slug END;
BEGIN
  IF v_was IS NOT DISTINCT FROM v_is THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.cms_page_redirects r WHERE r.type = v_type AND r.old_slug = v_is;
  -- Also for a deleted author: nobody sees the row, and it works again when
  -- they come back under another slug.
  IF v_was IS NOT NULL THEN
    INSERT INTO public.cms_page_redirects (type, old_slug, author_id, category_id)
    VALUES (v_type, v_was, CASE WHEN v_type = 'author' THEN NEW.id END, CASE WHEN v_type = 'category' THEN NEW.id END)
    ON CONFLICT (type, old_slug) DO UPDATE
      SET author_id = EXCLUDED.author_id, category_id = EXCLUDED.category_id, created_at = now();
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_keep_page_address() FROM public, anon, authenticated;

CREATE TRIGGER cms_authors_keep_address
  AFTER INSERT OR UPDATE OF slug, deleted_at ON public.cms_authors
  FOR EACH ROW EXECUTE FUNCTION public.cms_keep_page_address('author');
CREATE TRIGGER cms_categories_keep_address
  AFTER INSERT OR UPDATE OF slug ON public.cms_categories
  FOR EACH ROW EXECUTE FUNCTION public.cms_keep_page_address('category');

-- Access: what the public site needs. Not the old addresses of a deleted
-- author, whose page is a 404.
ALTER TABLE public.cms_page_redirects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_page_redirects FROM anon, authenticated;
GRANT ALL ON public.cms_page_redirects TO service_role;
GRANT SELECT ON public.cms_page_redirects TO anon, authenticated;
CREATE POLICY "Anyone reads redirects of pages on the site" ON public.cms_page_redirects FOR SELECT TO anon, authenticated
  USING (
    type = 'category'
    OR EXISTS (SELECT 1 FROM public.cms_authors a WHERE a.id = cms_page_redirects.author_id AND a.deleted_at IS NULL)
  );

-- The three functions below are rewritten from 20261227210000. New: a change of
-- address refreshes the site with 'immediate'. With 'stale' the next visitor
-- still got the old copy, where the new address is a 404 and the old one, or
-- one that was taken over, does what it did before. The two saves return the
-- mode, for the refresh web-admin does itself. The release before this one
-- ignores it.

CREATE OR REPLACE FUNCTION public.cms_save_category(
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
  v_was text;
  v_mode text;
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO public.cms_categories (slug, name, description, position)
    VALUES (p_slug, p_name, p_description, p_position)
    RETURNING id INTO v_id;
  ELSE
    SELECT c.slug INTO v_was FROM public.cms_categories c WHERE c.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;
    UPDATE public.cms_categories c
    SET slug = p_slug, name = p_name, description = p_description, position = p_position
    WHERE c.id = p_id
      AND (c.slug, c.name, c.description, c.position) IS DISTINCT FROM (p_slug, p_name, p_description, p_position);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('id', p_id, 'refresh_id', NULL);
    END IF;
  END IF;
  v_mode := CASE WHEN v_was IS DISTINCT FROM p_slug THEN 'immediate' ELSE 'stale' END;
  RETURN jsonb_build_object('id', v_id, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, v_mode), 'mode', v_mode);
END;
$$;

CREATE OR REPLACE FUNCTION public.cms_save_author(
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
  v_was text;
  v_mode text;
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO public.cms_authors (slug, name, role_title, bio, avatar_asset_id, social_links, user_id)
    VALUES (p_slug, p_name, p_role_title, p_bio, p_avatar_asset_id, p_social_links, p_user_id)
    RETURNING id INTO v_id;
  ELSE
    SELECT a.slug INTO v_was FROM public.cms_authors a WHERE a.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_not_found';
    END IF;
    UPDATE public.cms_authors a
    SET slug = p_slug, name = p_name, role_title = p_role_title, bio = p_bio,
      avatar_asset_id = p_avatar_asset_id, social_links = p_social_links, user_id = p_user_id
    WHERE a.id = p_id
      AND (a.slug, a.name, a.role_title, a.bio, a.avatar_asset_id, a.social_links, a.user_id)
        IS DISTINCT FROM (p_slug, p_name, p_role_title, p_bio, p_avatar_asset_id, p_social_links, p_user_id);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('id', p_id, 'refresh_id', NULL);
    END IF;
  END IF;
  v_mode := CASE WHEN v_was IS DISTINCT FROM p_slug THEN 'immediate' ELSE 'stale' END;
  RETURN jsonb_build_object('id', v_id, 'refresh_id', public.cms_queue_cache_tags(p_cache_tags, v_mode), 'mode', v_mode);
END;
$$;

-- Always 'immediate' now: an author who comes back brings their address along.
CREATE OR REPLACE FUNCTION public.cms_set_author_deleted(p_id uuid, p_deleted boolean, p_cache_tags text[])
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
  RETURN public.cms_queue_cache_tags(p_cache_tags, 'immediate');
END;
$$;
