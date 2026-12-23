-- CMS: which posts link to a post, now that a link can hold the id of the post
-- it goes to (20261230170000).

-- Every link in a stored body: the link marks, wherever they are (paragraphs,
-- lists, table cells, a guide's sections array), and the [label](address)
-- links typed into a challenge block's fields (inlineTextParts in @repo/cms),
-- which have no id.
CREATE FUNCTION public.cms_doc_links(p_doc jsonb)
RETURNS TABLE (href text, post_id text)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT attrs->>'href', attrs->>'postId'
  FROM jsonb_path_query(p_doc, 'lax $.**.marks[*] ? (@.type == "link").attrs') attrs
  UNION
  SELECT link[1], NULL
  FROM jsonb_path_query(p_doc, 'lax $.** ? (@.type starts with "challenge").attrs.**') field,
    -- `code` first: an address in there is text.
    regexp_matches(regexp_replace(field #>> '{}', '`[^`]+`', '', 'g'), '\]\(([^)\s]+)\)', 'g') link
  WHERE jsonb_typeof(field) = 'string'
$$;

REVOKE ALL ON FUNCTION public.cms_doc_links(jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_doc_links(jsonb) TO service_role;

-- Rewritten from its definition in 20261225133000. New: a link with the id of
-- this post counts whatever its address says, and one with the id of another
-- live post doesn't: that is where the site sends it.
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
      AND EXISTS (
        SELECT 1 FROM (SELECT a.path FROM addresses a UNION ALL SELECT p_content_id::text) look(what)
        WHERE strpos(b.body::text, look.what) > 0
      )
  ), hits AS (
    SELECT l.id, l.live, true AS link
    FROM likely l, public.cms_doc_links(l.body) link
    WHERE CASE
      WHEN link.post_id = p_content_id::text THEN public.cms_href_path(link.href, p_site_host) IS NOT NULL
      ELSE public.cms_href_path(link.href, p_site_host) IN (SELECT a.path FROM addresses a)
        AND NOT EXISTS (SELECT 1 FROM public.cms_content_published p WHERE p.content_id::text = link.post_id)
    END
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

-- cms_linked_from was the only one that used it.
DROP FUNCTION public.cms_doc_hrefs(jsonb);
