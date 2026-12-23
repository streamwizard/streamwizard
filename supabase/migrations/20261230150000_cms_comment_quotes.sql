-- A comment on a draft can quote the text it is about.
--
--   quote is what was selected, at most 300 characters. It is a copy: when the
--   post changes, the comment still says what it was about.
--   quote_place is what the editor finds it again by, in its own format
--   (commentQuoteSchema in web-admin). The database only limits its size.
--
-- The quote also goes to Discord with the comment, cut like the comment is.

ALTER TABLE public.cms_comments
  ADD COLUMN quote text,
  ADD COLUMN quote_place jsonb,
  ADD CONSTRAINT cms_comments_quote_check CHECK (char_length(quote) BETWEEN 1 AND 300),
  ADD CONSTRAINT cms_comments_quote_place_check CHECK (
    quote_place IS NULL
    OR (quote IS NOT NULL AND jsonb_typeof(quote_place) = 'object' AND char_length(quote_place::text) <= 1000)
  ),
  -- A deleted comment keeps nothing but its place in the thread.
  ADD CONSTRAINT cms_comments_deleted_quote_check CHECK (deleted_at IS NULL OR quote IS NULL);

-- The old function has to go first: with defaults for the new arguments, a
-- call with the old ones would fit both.
DROP FUNCTION public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[]);

-- Rewritten from its definition in 20261226100000, with the quote.
CREATE FUNCTION public.cms_add_comment(
  p_id uuid,
  p_content_id uuid,
  p_author uuid,
  p_body text,
  p_section_id uuid DEFAULT NULL,
  p_anchor text DEFAULT NULL,
  p_parent_id uuid DEFAULT NULL,
  p_section text DEFAULT NULL,
  p_mentions uuid[] DEFAULT '{}',
  p_quote text DEFAULT NULL,
  p_quote_place jsonb DEFAULT NULL
)
RETURNS public.cms_comments
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_comments;
BEGIN
  INSERT INTO public.cms_comments (id, content_id, section_id, anchor, parent_id, body, created_by, quote, quote_place)
  VALUES (p_id, p_content_id, p_section_id, p_anchor, p_parent_id, p_body, p_author, p_quote, p_quote_place)
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO c;

  IF NOT FOUND THEN
    SELECT * INTO c FROM public.cms_comments
    WHERE id = p_id AND content_id = p_content_id AND created_by = p_author AND body = p_body
      AND quote IS NOT DISTINCT FROM p_quote;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cms_comment_id_taken' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN c;
  END IF;

  PERFORM public.cms_emit_content_event('content.commented', p_content_id, p_author, jsonb_build_object(
    'comment_id', c.id,
    'reply', c.parent_id IS NOT NULL,
    'section', p_section,
    'quote', left(p_quote, 200) || CASE WHEN char_length(p_quote) > 200 THEN '…' ELSE '' END,
    'excerpt', left(p_body, 200) || CASE WHEN char_length(p_body) > 200 THEN '…' ELSE '' END
  ), p_mentions);
  RETURN c;
END;
$$;

-- Rewritten from its definition in 20261223150000: the quote goes with the text.
CREATE OR REPLACE FUNCTION public.cms_delete_comment(p_content_id uuid, p_comment_id uuid, p_actor uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_comments;
BEGIN
  -- The comment that started the thread is locked first. A reply being added
  -- or deleted at the same moment waits, so the checks below stay true.
  PERFORM 1 FROM public.cms_comments
  WHERE id = (SELECT coalesce(x.parent_id, x.id) FROM public.cms_comments x WHERE x.id = p_comment_id)
  FOR UPDATE;

  SELECT * INTO c FROM public.cms_comments
  WHERE id = p_comment_id AND content_id = p_content_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'gone';
  END IF;
  IF c.created_by IS NOT NULL AND c.created_by IS DISTINCT FROM p_actor THEN
    RETURN 'not_yours';
  END IF;

  IF EXISTS (SELECT 1 FROM public.cms_comments WHERE parent_id = c.id) THEN
    UPDATE public.cms_comments SET body = '', quote = NULL, quote_place = NULL, deleted_at = now() WHERE id = c.id;
    RETURN 'emptied';
  END IF;

  DELETE FROM public.cms_comments WHERE id = c.id;
  -- An empty placeholder is only there for its replies.
  DELETE FROM public.cms_comments p
  WHERE p.id = c.parent_id AND p.deleted_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.cms_comments r WHERE r.parent_id = p.id);
  RETURN 'deleted';
END;
$$;

-- Access: service role only, like the table. CREATE OR REPLACE kept it for cms_delete_comment.
REVOKE EXECUTE ON FUNCTION
  public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[], text, jsonb)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[], text, jsonb)
TO service_role;
