-- CMS: search posts by everything in them, for the admin list and the command menu.
--
-- Parts of words count, and accents and capitals don't: "stream" finds
-- "Livestream", "json" finds "settings.json" and "uber" finds "Über". The
-- Postgres language search misses all of those in our mix of Dutch, German,
-- English and product names.
--
-- There is no index. Every search reads all posts, which is fine for a few
-- hundred. When that gets slow, keep the normalised text in a side table with a
-- trigram index. Never as a column on cms_content: cms_content_snapshot would
-- copy it into every saved version.

CREATE EXTENSION IF NOT EXISTS "unaccent" WITH SCHEMA "extensions";

-- One page of posts that match every word of p_query, best match first. Titles
-- count most, then the slug, then tags, categories, authors, excerpt and
-- summary, then the text. A pasted link, a slug (also one the post used to have,
-- or still has on the site) or an id finds its post and puts it first.
--
-- An empty p_query matches everything, so the filters work on their own too.
-- p_status is a status, 'schedule_failed' for posts whose schedule didn't go
-- through, or 'changed' for live posts edited after they were last published:
-- the rule behind the "Unpublished changes" badge.
--
-- snippet is the line of text with the most matching words, section_title the
-- guide section it is in. When only a section's title matches, there is no
-- snippet. total counts all matches, not just this page.
CREATE OR REPLACE FUNCTION public.cms_search_content(
  p_query text,
  p_type text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_review_state text DEFAULT NULL,
  p_author_id uuid DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_trash boolean DEFAULT false,
  p_sort text DEFAULT 'relevance',
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (id uuid, section_title text, snippet text, score integer, total bigint)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH input AS (
    SELECT i.q,
      lower(extensions.unaccent(i.q)) AS norm,
      -- The last part of a pasted link, or the whole query when it isn't one.
      substring(regexp_replace(i.q, '[?#].*$', '') FROM '([^/]+)/*$') AS slug
    FROM (SELECT lower(btrim(left(coalesce(p_query, ''), 300))) AS q) i
  ),
  -- Compared with strpos, not LIKE, so nothing anyone types is a wildcard.
  words AS MATERIALIZED (
    SELECT DISTINCT w.word FROM input, regexp_split_to_table(input.norm, '\s+') AS w(word) WHERE w.word <> ''
  ),
  docs AS MATERIALIZED (
    SELECT c.id, c.title, c.updated_at, c.first_published_at,
      c.id::text AS id_text,
      lower(c.slug) AS slug,
      lower(p.slug) AS live_slug,
      lower(extensions.unaccent(c.title)) AS title_text,
      lower(extensions.unaccent(concat_ws(' ', c.excerpt, c.summary,
        (SELECT string_agg(t.name, ' ') FROM public.cms_content_tags ct JOIN public.cms_tags t ON t.id = ct.tag_id WHERE ct.content_id = c.id),
        (SELECT string_agg(k.name, ' ') FROM public.cms_content_categories cc JOIN public.cms_categories k ON k.id = cc.category_id WHERE cc.content_id = c.id),
        (SELECT string_agg(a.name, ' ') FROM public.cms_content_authors ca JOIN public.cms_authors a ON a.id = ca.author_id WHERE ca.content_id = c.id)
      ))) AS meta_text,
      CASE WHEN input.q = '' THEN '' ELSE lower(extensions.unaccent(concat_ws(E'\n', c.body_text,
        (SELECT string_agg(s.title || E'\n' || s.body_text, E'\n' ORDER BY s.position) FROM public.cms_guide_sections s WHERE s.content_id = c.id)
      ))) END AS body_text
    FROM public.cms_content c
    CROSS JOIN input
    LEFT JOIN public.cms_content_published p ON p.content_id = c.id
    WHERE (c.deleted_at IS NOT NULL) = coalesce(p_trash, false)
      AND (p_type IS NULL OR c.type = p_type)
      AND CASE coalesce(p_status, '')
        WHEN '' THEN true
        WHEN 'schedule_failed' THEN c.schedule_error IS NOT NULL
        WHEN 'changed' THEN c.draft_saved_at > p.snapshot_at
        ELSE c.status = p_status END
      AND (p_review_state IS NULL OR c.review_state = p_review_state)
      AND (p_author_id IS NULL OR EXISTS (SELECT 1 FROM public.cms_content_authors ca WHERE ca.content_id = c.id AND ca.author_id = p_author_id))
      AND (p_category_id IS NULL OR EXISTS (SELECT 1 FROM public.cms_content_categories cc WHERE cc.content_id = c.id AND cc.category_id = p_category_id))
  ),
  scored AS (
    SELECT d.id, d.title, d.updated_at, d.first_published_at, m.all_words, a.direct,
      (m.points
        + CASE WHEN a.direct THEN 1000 ELSE 0 END
        + CASE WHEN input.q = '' THEN 0 WHEN d.title_text = input.norm THEN 50 WHEN starts_with(d.title_text, input.norm) THEN 20 ELSE 0 END
      )::integer AS score
    FROM docs d
    CROSS JOIN input
    CROSS JOIN LATERAL (
      SELECT coalesce(bool_and(x.points > 0), true) AS all_words, coalesce(sum(x.points), 0) AS points
      FROM (
        SELECT CASE
          WHEN strpos(' ' || d.title_text, ' ' || w.word) > 0 THEN 10
          WHEN strpos(d.title_text, w.word) > 0 THEN 8
          WHEN strpos(d.slug, w.word) > 0 THEN 5
          WHEN strpos(d.meta_text, w.word) > 0 THEN 4
          WHEN strpos(d.body_text, w.word) > 0 THEN 1
          ELSE 0 END AS points
        FROM words w
      ) x
    ) m
    CROSS JOIN LATERAL (
      SELECT coalesce(d.slug = input.slug, false) OR coalesce(d.live_slug = input.slug, false)
        OR strpos(input.q, d.id_text) > 0
        OR EXISTS (SELECT 1 FROM public.cms_slug_redirects r WHERE r.content_id = d.id AND r.old_slug = input.slug) AS direct
    ) a
  ),
  found AS (
    SELECT s.*, count(*) OVER () AS total,
      -- id last: rows that are otherwise equal keep one order on every page.
      row_number() OVER (ORDER BY
        CASE WHEN p_sort = 'relevance' THEN s.score END DESC,
        CASE WHEN p_sort = 'published' THEN s.first_published_at END DESC NULLS LAST,
        CASE WHEN p_sort = 'title' THEN s.title END,
        s.updated_at DESC, s.id) AS place
    FROM scored s
    WHERE s.all_words OR s.direct
    ORDER BY place
    LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0)
  )
  SELECT f.id, hit.section_title, hit.snippet, f.score, f.total
  FROM found f
  LEFT JOIN LATERAL (
    SELECT nullif(l.section_title, '') AS section_title,
      -- pos is counted without accents, where a character like "ß" is two. Within
      -- one line that moves it a few places at most, less than the room around it.
      CASE WHEN l.text = '' THEN NULL ELSE
        CASE WHEN l.pos > 61 THEN '…' || regexp_replace(substr(l.text, l.pos - 60, 180), '^\S{0,20}\s+', '')
          ELSE left(l.text, 180) END
        || CASE WHEN length(l.text) > greatest(l.pos - 60, 1) + 179 THEN '…' ELSE '' END
      END AS snippet
    FROM (
      SELECT line.section_title, line.part, line.nr, line.text, count(*) AS hits, min(strpos(line.norm, w.word)) AS pos
      FROM (
        SELECT src.section_title, src.part, src.nr, src.text, lower(extensions.unaccent(coalesce(src.title_line, src.text))) AS norm
        FROM (
          SELECT NULL::text AS section_title, -1 AS part, t.nr, t.text, NULL::text AS title_line
          FROM public.cms_content c, string_to_table(c.body_text, E'\n') WITH ORDINALITY AS t(text, nr) WHERE c.id = f.id
          UNION ALL
          SELECT g.title, g.position, t.nr, t.text, NULL
          FROM public.cms_guide_sections g, string_to_table(g.body_text, E'\n') WITH ORDINALITY AS t(text, nr) WHERE g.content_id = f.id
          UNION ALL
          SELECT g.title, g.position, 0, '', g.title FROM public.cms_guide_sections g WHERE g.content_id = f.id
        ) src
      ) line
      JOIN words w ON strpos(line.norm, w.word) > 0
      GROUP BY line.section_title, line.part, line.nr, line.text
    ) l
    ORDER BY l.hits DESC, l.text = '', l.part, l.nr
    LIMIT 1
  ) hit ON true
  ORDER BY f.place;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_search_content(text, text, text, text, uuid, uuid, boolean, text, integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_search_content(text, text, text, text, uuid, uuid, boolean, text, integer, integer) TO service_role;
