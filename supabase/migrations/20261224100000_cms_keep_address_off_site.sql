-- CMS: a post that comes off the site keeps its address.
--
-- Unpublishing and trashing delete the public copy without keeping its slug,
-- so publishing again under a new slug left the old URL on a 404. Taking the
-- public copy away now writes the redirect a slug change writes, whichever
-- function does it. Nobody sees it while the post is off the site (the row
-- level security on cms_slug_redirects), and publishing at the same slug
-- again removes it.

CREATE OR REPLACE FUNCTION public.cms_keep_address()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- A post that is deleted for good takes its public copy along, and has
  -- nothing left to redirect to.
  INSERT INTO public.cms_slug_redirects (type, old_slug, content_id)
  SELECT OLD.type, OLD.slug, c.id FROM public.cms_content c WHERE c.id = OLD.content_id
  ON CONFLICT (type, old_slug) DO UPDATE SET content_id = EXCLUDED.content_id, created_at = now();
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_keep_address() FROM public, anon, authenticated;

CREATE TRIGGER cms_content_published_keep_address
  AFTER DELETE ON public.cms_content_published
  FOR EACH ROW EXECUTE FUNCTION public.cms_keep_address();

-- Posts that came off the site before this: their last published version has
-- the address they were at. An address that redirects or has a live post
-- already keeps what it has.
INSERT INTO public.cms_slug_redirects (type, old_slug, content_id)
SELECT DISTINCT ON (r.content_id) c.type, r.snapshot->>'slug', r.content_id
FROM public.cms_revisions r
JOIN public.cms_content c ON c.id = r.content_id
WHERE r.kind = 'publish'
  AND NOT EXISTS (SELECT 1 FROM public.cms_content_published p WHERE p.content_id = r.content_id)
ORDER BY r.content_id, r.created_at DESC
ON CONFLICT (type, old_slug) DO NOTHING;
DELETE FROM public.cms_slug_redirects r
USING public.cms_content_published p
WHERE p.type = r.type AND p.slug = r.old_slug;
