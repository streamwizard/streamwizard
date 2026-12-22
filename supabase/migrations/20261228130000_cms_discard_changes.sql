-- CMS: put a draft back to what is on the site.
--
-- The version stored when the post was last published goes back into the draft,
-- settings and address included. It goes through cms_save_draft as a restore,
-- so the draft it replaces is in the history first. Nothing on the site changes.
--
-- p_expected_lock_version is required: a publish or a save raises it, so what
-- is read here is still what is live when the save takes the post's lock.
--
-- Afterwards the draft has no unpublished changes, so draft_saved_at becomes
-- the time of the live copy. Unless something was left out because it was
-- deleted since (a tag or category; an image of a live post can't be): then the
-- draft does differ from the site. A review ends, like it does when a post is
-- published: there is nothing left to read.
--
-- Returns what cms_save_draft returns, plus kept_revision_id: the version that
-- holds the draft it replaced, or null when the draft was the same already.
CREATE FUNCTION public.cms_discard_changes(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_content;
  v_live_at timestamptz;
  v_live_tags uuid[];
  s jsonb;
  v_saved jsonb;
  v_kept uuid;
BEGIN
  IF p_expected_lock_version IS NULL THEN
    RAISE EXCEPTION 'cms_invalid: a lock version is required';
  END IF;
  -- Not locked: the save locks the post, after the categories.
  SELECT * INTO c FROM public.cms_content WHERE id = p_content_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  SELECT snapshot_at, tag_ids INTO v_live_at, v_live_tags
    FROM public.cms_content_published WHERE content_id = c.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_invalid: the post isn''t on the site';
  END IF;
  -- Every publish stores one, also the scheduled ones.
  SELECT snapshot INTO s FROM public.cms_revisions
    WHERE content_id = c.id AND kind = 'publish' ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;

  v_saved := public.cms_save_draft(
    c.id,
    p_actor,
    p_expected_lock_version,
    s - 'id' - 'type' - 'sections' - 'author_ids' - 'category_ids' - 'tag_ids' - 'related_ids',
    coalesce(s->'sections', '[]'::jsonb),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'author_ids', '[]')) x),
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'category_ids', '[]')) x),
    -- Merging two tags changes the live copy, and leaves the versions alone.
    v_live_tags,
    ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(s->'related_ids', '[]')) x),
    'restore'
  );

  IF (v_saved->>'content_version')::integer <> c.content_version THEN
    -- Stored by that save, or the newest version was the same draft already.
    SELECT id INTO v_kept FROM public.cms_revisions
      WHERE content_id = c.id ORDER BY created_at DESC LIMIT 1;
  END IF;

  UPDATE public.cms_content SET
    draft_saved_at = CASE WHEN v_saved->'left_out' = '{}'::jsonb THEN v_live_at ELSE draft_saved_at END,
    review_state = 'none',
    reviewed_by = NULL,
    reviewed_at = NULL
  WHERE id = c.id;

  RETURN v_saved || jsonb_build_object('kept_revision_id', v_kept);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_discard_changes(uuid, uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_discard_changes(uuid, uuid, integer) TO service_role;
