-- CMS: empty "Untitled" drafts go to the trash by themselves.
--
-- "New blog post" makes a draft right away, and one nobody writes in stays in
-- the list for good. rest-api calls cms_trash_empty_drafts for the ones that
-- are still as they were made. They go to the trash, where they can be
-- restored; nothing is deleted.
--
-- What counts as empty is a list of what a new draft looks like, not a list of
-- what to look for. A field, a block or a column these functions don't know
-- keeps the draft where it is.

-- True unless a snapshot (cms_content_snapshot, cms_revisions.snapshot) is that
-- of a post nobody has put anything in. Who the authors are doesn't count: a
-- new post gets its maker's own profile.
CREATE FUNCTION public.cms_snapshot_has_content(p_snapshot jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_each(p_snapshot) f
    WHERE f.key NOT IN ('id', 'type', 'author_ids', 'reading_time_minutes')
      AND (CASE f.key
        -- What it is called until it has a title. Any other slug was typed.
        WHEN 'slug' THEN f.value #>> '{}' ~ '^untitled-[0-9a-f]{8}$'
        WHEN 'comments_enabled' THEN f.value = 'true'
        WHEN 'word_count' THEN f.value = '0'
        -- Typing something and removing it again leaves an empty paragraph.
        WHEN 'body' THEN NOT jsonb_path_exists(f.value, '$.content[*] ? (!(@.type == "paragraph") || exists(@.content[*]))')
        -- EMPTY_CHALLENGE_FIELDS in @repo/cms; null for the other types.
        WHEN 'challenge' THEN f.value IN ('null',
          '{"release_slug": "", "loader": "paper", "minecraft_version": "", "links": {}, "commands": [], "settings": []}')
        ELSE f.value IN ('null', 'false', '""', '[]', '{}')
      END) IS NOT TRUE
  );
$$;

-- Whether a draft is still as it was made and was last touched before
-- p_untouched_since: no title, text, sections, images or settings, now or in a
-- kept version, and nothing around it that someone did.
CREATE FUNCTION public.cms_is_empty_draft(p_content_id uuid, p_untouched_since timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cms_content c
    WHERE c.id = p_content_id
      AND c.deleted_at IS NULL
      AND greatest(c.created_at, c.updated_at, c.draft_saved_at) < p_untouched_since
      -- Never scheduled, on the site or up for review.
      AND c.status = 'draft'
      AND c.publish_at IS NULL
      AND c.schedule_error IS NULL
      AND c.first_published_at IS NULL
      AND c.review_state = 'none'
      AND c.reviewed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.cms_schedule_failures f WHERE f.content_id = c.id)
      AND NOT public.cms_snapshot_has_content(public.cms_content_snapshot(c.id))
      AND NOT EXISTS (
        SELECT 1 FROM public.cms_revisions r
        WHERE r.content_id = c.id AND public.cms_snapshot_has_content(r.snapshot)
      )
      AND NOT EXISTS (SELECT 1 FROM public.cms_comments m WHERE m.content_id = c.id)
      -- An author someone picked, instead of the profile of whoever made it.
      AND NOT EXISTS (
        SELECT 1 FROM public.cms_content_authors x JOIN public.cms_authors a ON a.id = x.author_id
        WHERE x.content_id = c.id AND (a.user_id = c.created_by) IS NOT TRUE
      )
      -- Another post names it, or someone can open a preview of it right now.
      AND NOT EXISTS (SELECT 1 FROM public.cms_related_content x WHERE x.related_id = c.id)
      AND NOT EXISTS (
        SELECT 1 FROM public.cms_preview_tokens t
        WHERE t.content_id = c.id AND t.revoked_at IS NULL AND t.expires_at > now()
      )
  );
$$;

-- Moves up to p_limit empty drafts that nobody touched for p_untouched to the
-- trash, and returns their ids. A draft that is being saved or commented on at
-- this moment is locked, and skipped.
CREATE FUNCTION public.cms_trash_empty_drafts(p_untouched interval, p_limit integer)
RETURNS SETOF uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_since timestamptz := now() - p_untouched;
  v_id uuid;
BEGIN
  FOR v_id IN
    SELECT c.id FROM public.cms_content c
    WHERE c.deleted_at IS NULL AND c.status = 'draft' AND c.title = '' AND c.updated_at < v_since
      AND public.cms_is_empty_draft(c.id, v_since)
    ORDER BY c.updated_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    -- Again now that nobody else can change it: a comment or a save can have
    -- landed between the look at the list and the lock.
    IF public.cms_is_empty_draft(v_id, v_since) THEN
      PERFORM public.cms_trash(v_id, NULL, NULL);
      RETURN NEXT v_id;
    END IF;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_snapshot_has_content(jsonb) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_is_empty_draft(uuid, timestamptz) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_trash_empty_drafts(interval, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_snapshot_has_content(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_is_empty_draft(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_trash_empty_drafts(interval, integer) TO service_role;
