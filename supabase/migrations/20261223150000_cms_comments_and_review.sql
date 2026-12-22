-- Two things about the notes on a draft:
--
--   Deleting a comment never takes other people's replies with it. A comment
--   with replies stays as an empty placeholder ("Deleted comment" in
--   web-admin) until its last reply is gone.
--
--   A review remembers who read the post and when, so later edits can be told
--   apart from what was read. Publishing closes the review.

-- Comments --------------------------------------------------------------------

ALTER TABLE public.cms_comments
  -- Set on a comment that was deleted while it had replies. Its text is gone.
  ADD COLUMN deleted_at timestamptz,
  DROP CONSTRAINT cms_comments_body_check,
  ADD CONSTRAINT cms_comments_body_check CHECK (
    CASE WHEN deleted_at IS NULL THEN char_length(body) BETWEEN 1 AND 4000 ELSE body = '' END
  ),
  -- Was ON DELETE CASCADE. NO ACTION rather than RESTRICT: it is checked at
  -- the end of the statement, so deleting a post still takes all its comments.
  DROP CONSTRAINT cms_comments_parent_id_fkey,
  ADD CONSTRAINT cms_comments_parent_id_fkey
    FOREIGN KEY (parent_id) REFERENCES public.cms_comments(id) ON DELETE NO ACTION;

-- Deletes one comment for an admin. Only its writer may, except when the
-- writer's account is gone: then any admin may, or nobody ever could.
-- Returns 'deleted', 'emptied' (it had replies), 'not_yours' or 'gone'.
CREATE FUNCTION public.cms_delete_comment(p_content_id uuid, p_comment_id uuid, p_actor uuid)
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
    UPDATE public.cms_comments SET body = '', deleted_at = now() WHERE id = c.id;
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

-- The newest p_limit comments of a post, newest first, plus the comments they
-- reply to, so a new reply in an old thread always has its thread.
CREATE FUNCTION public.cms_list_comments(p_content_id uuid, p_limit integer DEFAULT 500)
RETURNS SETOF public.cms_comments
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH newest AS (
    SELECT id, parent_id FROM public.cms_comments
    WHERE content_id = p_content_id
    ORDER BY created_at DESC, id
    LIMIT p_limit
  )
  SELECT c.* FROM public.cms_comments c
  WHERE c.id IN (SELECT id FROM newest UNION SELECT parent_id FROM newest)
  ORDER BY c.created_at DESC, c.id;
$$;

-- Review ----------------------------------------------------------------------

ALTER TABLE public.cms_content
  -- Who last said "Looks good" or asked for changes, and when. Empty while
  -- nobody has: 'none' and 'requested' are not an answer.
  ADD COLUMN reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at timestamptz;

-- Rewritten from its definition in 20261022120000: a version holds what was
-- written, not who read it. Also leaves out draft_saved_at and draft_saved_by
-- for the same reason; a key the row doesn't have is ignored.
CREATE OR REPLACE FUNCTION public.cms_content_snapshot(p_content_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT to_jsonb(c)
      - 'status' - 'publish_at' - 'scheduled_by' - 'schedule_error' - 'first_published_at'
      - 'content_updated_at' - 'lock_version' - 'revalidate_tags' - 'created_by' - 'updated_by'
      - 'created_at' - 'updated_at' - 'deleted_at' - 'review_state'
      - 'draft_saved_at' - 'draft_saved_by'
      - 'reviewed_by' - 'reviewed_at'
    || jsonb_build_object(
      'sections', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'anchor', s.anchor, 'body', s.body, 'body_text', s.body_text) ORDER BY s.position)
        FROM cms_guide_sections s WHERE s.content_id = c.id
      ), '[]'::jsonb),
      'author_ids', coalesce((SELECT jsonb_agg(a.author_id ORDER BY a.position, a.author_id) FROM cms_content_authors a WHERE a.content_id = c.id), '[]'::jsonb),
      'category_ids', coalesce((SELECT jsonb_agg(x.category_id ORDER BY x.category_id) FROM cms_content_categories x WHERE x.content_id = c.id), '[]'::jsonb),
      'tag_ids', coalesce((SELECT jsonb_agg(x.tag_id ORDER BY x.tag_id) FROM cms_content_tags x WHERE x.content_id = c.id), '[]'::jsonb),
      'related_ids', coalesce((SELECT jsonb_agg(x.related_id ORDER BY x.position, x.related_id) FROM cms_related_content x WHERE x.content_id = c.id), '[]'::jsonb)
    )
  FROM cms_content c
  WHERE c.id = p_content_id;
$$;

-- Returns whether the post exists. reviewed_at comes from the database clock,
-- so it equals the updated_at of this same change and only a later one is newer.
CREATE FUNCTION public.cms_set_review_state(p_content_id uuid, p_state text, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.cms_content SET
    review_state = p_state,
    reviewed_by = CASE WHEN p_state IN ('changes', 'approved') THEN p_actor END,
    reviewed_at = CASE WHEN p_state IN ('changes', 'approved') THEN now() END
  WHERE id = p_content_id AND deleted_at IS NULL;
  RETURN FOUND;
END;
$$;

-- A review is about the next version to go live, so publishing ends it. A
-- trigger, because posts are published by hand and by the scheduler.
-- snapshot_at only moves when a post is published.
CREATE FUNCTION public.cms_publish_ends_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.cms_content SET review_state = 'none', reviewed_by = NULL, reviewed_at = NULL
  WHERE id = NEW.content_id AND review_state <> 'none';
  RETURN NULL;
END;
$$;

CREATE TRIGGER cms_content_published_ends_review
  AFTER INSERT OR UPDATE OF snapshot_at ON public.cms_content_published
  FOR EACH ROW EXECUTE FUNCTION public.cms_publish_ends_review();

-- Access: service role only, like the tables ------------------------------------

REVOKE EXECUTE ON FUNCTION
  public.cms_delete_comment(uuid, uuid, uuid),
  public.cms_list_comments(uuid, integer),
  public.cms_set_review_state(uuid, text, uuid),
  public.cms_publish_ends_review()
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.cms_delete_comment(uuid, uuid, uuid),
  public.cms_list_comments(uuid, integer),
  public.cms_set_review_state(uuid, text, uuid),
  public.cms_publish_ends_review()
TO service_role;
