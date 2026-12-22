-- CMS: which posts link to a post.
--
-- Asked when someone is about to take a post off the site, and by the Details
-- tab. Links are plain addresses in the bodies, so this reads the bodies: the
-- text test in cms_linked_from skips every body that can't hold a match, which
-- keeps it at a few hundred milliseconds for hundreds of long guides. It isn't
-- meant for something that runs on every page load.

-- Every link address in a stored body: the link marks, wherever they are
-- (paragraphs, lists, table cells, a guide's sections array), and the
-- [label](address) links typed into a challenge block's fields
-- (inlineTextParts in @repo/cms).
CREATE OR REPLACE FUNCTION public.cms_doc_hrefs(p_doc jsonb)
RETURNS SETOF text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT href #>> '{}'
  FROM jsonb_path_query(p_doc, 'lax $.**.marks[*] ? (@.type == "link").attrs.href') href
  UNION
  SELECT link[1]
  FROM jsonb_path_query(p_doc, 'lax $.** ? (@.type starts with "challenge").attrs.**') field,
    -- `code` first: an address in there is text.
    regexp_matches(regexp_replace(field #>> '{}', '`[^`]+`', '', 'g'), '\]\(([^)\s]+)\)', 'g') link
  WHERE jsonb_typeof(field) = 'string'
$$;

-- '/guides/setup?x#y' and 'https://<our host>/guides/setup/' -> '/guides/setup'.
-- Null for another site, and for full addresses when p_site_host isn't known.
CREATE OR REPLACE FUNCTION public.cms_href_path(p_href text, p_site_host text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT regexp_replace(part[2], '/$', '')
  FROM regexp_match(p_href, '^(?:https?://([^/?#]+))?(/[^?#]*)', 'i') part
  WHERE part[1] IS NULL OR lower(part[1]) = lower(p_site_host)
$$;

-- p_base_paths is CONTENT_BASE_PATHS from @repo/cms ({"guide": "/guides", ...}),
-- so the addresses stay defined in one place. A live post's addresses are the
-- one it has on the site and its old ones that redirect; a post that isn't live
-- has its draft's address instead, unless another post is live there.
--
-- live_link and live_related are what readers see now, draft_link and
-- draft_related what the working copy says: a link can be in one and not in
-- the other. title and status are the working copy's.
CREATE OR REPLACE FUNCTION public.cms_linked_from(p_content_id uuid, p_base_paths jsonb, p_site_host text DEFAULT NULL)
RETURNS TABLE (
  content_id uuid,
  type text,
  title text,
  status text,
  live_link boolean,
  draft_link boolean,
  live_related boolean,
  draft_related boolean
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH addresses AS (
    SELECT (p_base_paths->>p.type) || '/' || p.slug AS path
    FROM public.cms_content_published p WHERE p.content_id = p_content_id
    UNION
    SELECT (p_base_paths->>r.type) || '/' || r.old_slug
    FROM public.cms_slug_redirects r WHERE r.content_id = p_content_id
    UNION
    SELECT (p_base_paths->>c.type) || '/' || c.slug
    FROM public.cms_content c
    WHERE c.id = p_content_id
      AND NOT EXISTS (SELECT 1 FROM public.cms_content_published p WHERE p.content_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM public.cms_content_published p WHERE p.type = c.type AND p.slug = c.slug)
  ), bodies AS (
    SELECT c.id, false AS live, c.body FROM public.cms_content c WHERE c.deleted_at IS NULL
    UNION ALL
    SELECT s.content_id, false, s.body FROM public.cms_guide_sections s
    UNION ALL
    SELECT p.content_id, true, p.body FROM public.cms_content_published p
    UNION ALL
    SELECT p.content_id, true, p.sections FROM public.cms_content_published p WHERE p.sections <> '[]'::jsonb
  ), likely AS (
    -- Cheap, and also true for a longer slug or plain text. The exact match is below.
    SELECT b.id, b.live, b.body FROM bodies b
    WHERE b.id <> p_content_id
      AND EXISTS (SELECT 1 FROM addresses a WHERE strpos(b.body::text, a.path) > 0)
  ), hits AS (
    SELECT l.id, l.live, true AS link
    FROM likely l, public.cms_doc_hrefs(l.body) href
    WHERE public.cms_href_path(href, p_site_host) IN (SELECT a.path FROM addresses a)
    UNION ALL
    SELECT r.content_id, false, false FROM public.cms_related_content r WHERE r.related_id = p_content_id
    UNION ALL
    SELECT p.content_id, true, false FROM public.cms_content_published p WHERE p_content_id = ANY (p.related_ids)
  )
  SELECT c.id, c.type, c.title, c.status,
    bool_or(h.live AND h.link), bool_or(NOT h.live AND h.link),
    bool_or(h.live AND NOT h.link), bool_or(NOT h.live AND NOT h.link)
  FROM hits h
  JOIN public.cms_content c ON c.id = h.id
  WHERE c.deleted_at IS NULL AND c.id <> p_content_id
  GROUP BY c.id
  ORDER BY lower(c.title), c.id
$$;

REVOKE ALL ON FUNCTION public.cms_doc_hrefs(jsonb) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_href_path(text, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_linked_from(uuid, jsonb, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_doc_hrefs(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_href_path(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_linked_from(uuid, jsonb, text) TO service_role;
