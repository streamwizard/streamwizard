-- CMS: plan, move, cancel and finish an update to a live post (SW-716).

-- Stores the draft as the version that is planned, and returns its id. When the
-- draft is still the version that was planned before, that one is used again.
-- Dated now, and always after the version before it: what is saved to the draft
-- from here on isn't in it.
CREATE FUNCTION public.cms_store_planned_version(c public.cms_content, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_version jsonb := public.cms_content_snapshot(c.id);
  v_at timestamptz;
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.cms_content_published p WHERE p.content_id = c.id AND c.draft_saved_at > p.snapshot_at
  ) THEN
    RAISE EXCEPTION 'cms_invalid: there are no changes to schedule';
  END IF;
  SELECT greatest(clock_timestamp(), max(r.created_at) + interval '1 microsecond') INTO v_at
    FROM public.cms_revisions r WHERE r.content_id = c.id;

  UPDATE public.cms_revisions SET created_at = v_at, created_by = p_actor
    WHERE id = c.planned_revision_id AND snapshot = v_version
    RETURNING id INTO v_id;
  IF NOT FOUND THEN
    INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, created_at)
    VALUES (c.id, 'planned', v_version, p_actor, v_at)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$$;

-- Rewritten from its definition in 20261223110000. New: a live post keeps its
-- status, and gets its draft as it is now planned as an update. One that was
-- planned before makes way for it; its version stays in the history.
-- Returns { lock_version, publish_at, revision_id }, the last one for an update.
CREATE OR REPLACE FUNCTION public.cms_schedule(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_publish_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  v_lock integer;
  v_revision_id uuid;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  IF c.status NOT IN ('draft', 'scheduled', 'published') THEN
    RAISE EXCEPTION 'cms_invalid: a % post can''t be scheduled', c.status;
  END IF;
  IF p_publish_at IS NULL OR p_publish_at <= now() THEN
    RAISE EXCEPTION 'cms_invalid: the publish time has to be in the future';
  END IF;
  PERFORM cms_assert_publishable(c.id);
  IF c.status = 'published' THEN
    v_revision_id := cms_store_planned_version(c, p_actor);
  END IF;

  UPDATE cms_content SET
    status = CASE WHEN c.status = 'published' THEN 'published' ELSE 'scheduled' END,
    planned_revision_id = v_revision_id,
    publish_at = p_publish_at,
    scheduled_by = p_actor,
    schedule_error = NULL,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  RETURN jsonb_build_object('lock_version', v_lock, 'publish_at', p_publish_at, 'revision_id', v_revision_id);
END;
$$;

-- Rewritten from its definition in 20261014120400. New: for a live post it
-- cancels the planned update.
CREATE OR REPLACE FUNCTION public.cms_unschedule(p_content_id uuid, p_actor uuid, p_expected_lock_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  v_lock integer;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);
  IF c.status <> 'scheduled' AND c.planned_revision_id IS NULL THEN
    RAISE EXCEPTION 'cms_invalid: a % post isn''t scheduled', c.status;
  END IF;

  UPDATE cms_content SET
    status = CASE WHEN c.status = 'published' THEN 'published' ELSE 'draft' END,
    planned_revision_id = NULL,
    publish_at = NULL,
    scheduled_by = NULL,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  RETURN jsonb_build_object('lock_version', v_lock);
END;
$$;

-- Another time for a planned update. The version stays the one that was stored.
-- Returns { lock_version, publish_at }.
CREATE FUNCTION public.cms_move_planned_update(
  p_content_id uuid,
  p_actor uuid,
  p_expected_lock_version integer,
  p_publish_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.cms_content;
  v_lock integer;
BEGIN
  c := public.cms_lock_content(p_content_id, p_expected_lock_version);
  IF c.planned_revision_id IS NULL THEN
    RAISE EXCEPTION 'cms_invalid: this post has no planned update';
  END IF;
  IF p_publish_at IS NULL OR p_publish_at <= now() THEN
    RAISE EXCEPTION 'cms_invalid: the publish time has to be in the future';
  END IF;

  UPDATE public.cms_content SET
    publish_at = p_publish_at,
    scheduled_by = p_actor,
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id
  RETURNING lock_version INTO v_lock;

  RETURN jsonb_build_object('lock_version', v_lock, 'publish_at', p_publish_at);
END;
$$;

-- A stored version without the categories, tags and related posts that were
-- deleted since, like cms_save_draft leaves them out. The first category that
-- is left takes over as the main one. Images can't be deleted while a version
-- is planned, and authors never really are.
CREATE FUNCTION public.cms_version_without_deleted(p_version jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT p_version || jsonb_build_object(
    'category_ids', to_jsonb(k.category_ids),
    'tag_ids', to_jsonb(ARRAY(SELECT t.id FROM public.cms_tags t WHERE t.id = ANY (public.cms_jsonb_uuids(p_version->'tag_ids')) ORDER BY t.id)),
    'related_ids', to_jsonb(ARRAY(
      SELECT c.id FROM unnest(public.cms_jsonb_uuids(p_version->'related_ids')) WITH ORDINALITY AS x(id, n)
      JOIN public.cms_content c ON c.id = x.id ORDER BY x.n
    )),
    'primary_category_id', CASE
      WHEN p_version->>'primary_category_id' IS NULL THEN NULL
      WHEN (p_version->>'primary_category_id')::uuid = ANY (k.category_ids) THEN p_version->>'primary_category_id'
      ELSE k.category_ids[1]::text
    END
  )
  FROM (
    SELECT ARRAY(
      SELECT x.id FROM public.cms_categories x WHERE x.id = ANY (public.cms_jsonb_uuids(p_version->'category_ids')) ORDER BY x.id
    ) AS category_ids
  ) k;
$$;

-- Puts the planned version of a post on the site. The caller has locked the
-- post. The version becomes the post's latest 'publish' version, which is what
-- "Discard changes" goes back to.
--
-- The draft can be another text by now. What was saved to it after the update
-- was planned stays, as unpublished changes, and so does its review. Without
-- such changes the draft becomes what is live: it can still differ, after
-- "Discard changes" put it back to the version that was live before.
CREATE FUNCTION public.cms_publish_planned(c public.cms_content)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_version jsonb;
  v_planned_at timestamptz;
  v_result jsonb;
  v_same boolean;
  v_edited boolean;
BEGIN
  SELECT public.cms_version_without_deleted(r.snapshot), r.created_at INTO v_version, v_planned_at
    FROM public.cms_revisions r WHERE r.id = c.planned_revision_id;
  PERFORM public.cms_assert_version_publishable(c.id, v_version, true);

  v_same := public.cms_content_snapshot(c.id) = v_version;
  v_edited := NOT v_same AND c.draft_saved_at > v_planned_at;
  IF NOT v_same AND NOT v_edited THEN
    PERFORM public.cms_save_draft(
      c.id,
      c.scheduled_by,
      NULL,
      v_version - 'id' - 'type' - 'sections' - 'author_ids' - 'category_ids' - 'tag_ids' - 'related_ids',
      v_version->'sections',
      public.cms_jsonb_uuids(v_version->'author_ids'),
      public.cms_jsonb_uuids(v_version->'category_ids'),
      public.cms_jsonb_uuids(v_version->'tag_ids'),
      public.cms_jsonb_uuids(v_version->'related_ids'),
      'restore'
    );
  END IF;

  v_result := public.cms_put_live(c, c.scheduled_by, v_version, v_planned_at, false);
  UPDATE public.cms_revisions SET
    kind = 'publish',
    snapshot = v_version,
    created_at = (
      SELECT greatest(now(), max(r.created_at) + interval '1 microsecond') FROM public.cms_revisions r WHERE r.content_id = c.id
    )
  WHERE id = c.planned_revision_id;

  -- Going live ended the review (cms_publish_ends_review). That is about the
  -- newer changes, so it goes on.
  UPDATE public.cms_content SET
    draft_saved_at = CASE WHEN v_edited THEN draft_saved_at ELSE v_planned_at END,
    review_state = CASE WHEN v_edited THEN c.review_state ELSE review_state END,
    reviewed_by = CASE WHEN v_edited THEN c.reviewed_by ELSE reviewed_by END,
    reviewed_at = CASE WHEN v_edited THEN c.reviewed_at ELSE reviewed_at END
  WHERE id = c.id;
  RETURN v_result;
END;
$$;

-- The two functions of the scheduler in rest-api, rewritten from 20261228100000.
-- New: planned updates are due too, with the id of their version. A rest-api
-- from before this migration doesn't send that id back, and then nothing
-- happens: its checks were on the draft. Those updates wait for the new one.

-- First publishes come before updates of the same time, so an update can link
-- to a post that goes live with it.
DROP FUNCTION public.cms_due_scheduled(integer);
CREATE FUNCTION public.cms_due_scheduled(p_limit integer)
RETURNS TABLE (content_id uuid, lock_version integer, revision_id uuid)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT c.id, c.lock_version, c.planned_revision_id
  FROM public.cms_content c
  WHERE (c.status = 'scheduled' OR c.planned_revision_id IS NOT NULL)
    AND c.deleted_at IS NULL AND c.publish_at <= now()
    AND NOT EXISTS (
      SELECT 1 FROM public.cms_schedule_failures w
      WHERE w.content_id = c.id AND w.publish_at = c.publish_at AND w.retry_at > now()
    )
  ORDER BY c.publish_at, c.planned_revision_id IS NOT NULL, c.id
  LIMIT p_limit;
$$;

-- p_revision_id: the planned version that was checked. It never changes, so for
-- an update this is what has to be the same still, and not the lock version: an
-- admin who is typing in the draft doesn't hold it up. An update that fails for
-- good is cancelled, with the same schedule_error and the same row in
-- cms_schedule_failures as a first publish. The post stays live as it was.
DROP FUNCTION public.cms_finish_scheduled(uuid, integer, text, text[]);
CREATE FUNCTION public.cms_finish_scheduled(
  p_content_id uuid,
  p_lock_version integer,
  p_outcome text,
  p_problems text[] DEFAULT '{}',
  p_revision_id uuid DEFAULT NULL
)
RETURNS TABLE (
  content_id uuid,
  scheduled_by uuid,
  ok boolean,
  result jsonb,
  error text,
  detail text,
  retry_at timestamptz
)
LANGUAGE plpgsql
SET search_path = ''
SET lock_timeout = '2s'
AS $$
#variable_conflict use_column
DECLARE
  c public.cms_content;
  f public.cms_schedule_failures;
  v_attempts integer;
BEGIN
  SELECT * INTO c FROM public.cms_content p
  WHERE p.id = p_content_id AND p.publish_at <= now() AND p.deleted_at IS NULL
    AND CASE WHEN p_revision_id IS NULL THEN p.status = 'scheduled' AND p.lock_version = p_lock_version
      ELSE p.planned_revision_id = p_revision_id END
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT * INTO f FROM public.cms_schedule_failures w WHERE w.content_id = c.id AND w.publish_at = c.publish_at;
  -- Another scheduler tried this version a moment ago.
  IF f.retry_at > now() THEN
    RETURN;
  END IF;

  content_id := c.id;
  scheduled_by := c.scheduled_by;
  ok := false;

  IF p_outcome = 'passed' THEN
    BEGIN
      IF p_revision_id IS NULL THEN
        result := public.cms_publish(c.id, c.scheduled_by, c.lock_version, false);
      ELSE
        result := public.cms_publish_planned(c);
      END IF;
      DELETE FROM public.cms_schedule_failures w WHERE w.content_id = c.id;
      ok := true;
    EXCEPTION WHEN OTHERS THEN
      result := NULL;
      error := public.cms_schedule_error_code(SQLSTATE, SQLERRM);
      detail := SQLERRM;
    END;
  ELSE
    error := p_outcome;
  END IF;

  IF NOT ok THEN
    v_attempts := coalesce(f.attempts, 0) + 1;
    IF error IN ('temporary', 'too_new') AND v_attempts < 5 THEN
      retry_at := now() + make_interval(mins => least(2 ^ (v_attempts - 1), 4)::integer);
    ELSE
      UPDATE public.cms_content p SET
        status = CASE WHEN p_revision_id IS NULL THEN 'draft' ELSE p.status END,
        planned_revision_id = NULL,
        publish_at = NULL,
        scheduled_by = NULL,
        schedule_error = error,
        lock_version = p.lock_version + 1
      WHERE p.id = c.id;
    END IF;
    INSERT INTO public.cms_schedule_failures (content_id, publish_at, attempts, retry_at, code, problems)
    VALUES (c.id, c.publish_at, v_attempts, retry_at, error, coalesce(p_problems, '{}'))
    ON CONFLICT ON CONSTRAINT cms_schedule_failures_pkey DO UPDATE SET
      publish_at = EXCLUDED.publish_at, attempts = EXCLUDED.attempts, retry_at = EXCLUDED.retry_at,
      code = EXCLUDED.code, problems = EXCLUDED.problems, failed_at = now();
  END IF;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.cms_store_planned_version(public.cms_content, uuid),
  public.cms_move_planned_update(uuid, uuid, integer, timestamptz),
  public.cms_version_without_deleted(jsonb),
  public.cms_publish_planned(public.cms_content),
  public.cms_due_scheduled(integer),
  public.cms_finish_scheduled(uuid, integer, text, text[], uuid)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.cms_store_planned_version(public.cms_content, uuid),
  public.cms_move_planned_update(uuid, uuid, integer, timestamptz),
  public.cms_version_without_deleted(jsonb),
  public.cms_publish_planned(public.cms_content),
  public.cms_due_scheduled(integer),
  public.cms_finish_scheduled(uuid, integer, text, text[], uuid)
TO service_role;
