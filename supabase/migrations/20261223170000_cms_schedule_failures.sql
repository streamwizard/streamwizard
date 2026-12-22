-- CMS: a scheduled post that couldn't go live. SW-658.
--
-- Any error used to cancel the schedule for good, and the database's own
-- error text ended up in front of the admin. Now a temporary error leaves the
-- post scheduled and is tried again, and a final one stores a code that
-- @repo/cms (schedule-failure.ts) puts into words.

-- The last time a post's schedule didn't work, one row per post. A row says
-- something about the current schedule only when publish_at still matches the
-- post's: a post that was given a new time starts counting again. It is a
-- table of its own because every write to cms_content bumps updated_at, and
-- a retry is not an edit.
CREATE TABLE public.cms_schedule_failures (
  content_id uuid NOT NULL,
  -- When the post should have gone live.
  publish_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  -- The next try. null = given up: the post is a draft again.
  retry_at timestamptz,
  code text NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cms_schedule_failures_pkey PRIMARY KEY (content_id),
  CONSTRAINT cms_schedule_failures_content_id_fkey FOREIGN KEY (content_id) REFERENCES public.cms_content(id) ON DELETE CASCADE,
  CONSTRAINT cms_schedule_failures_attempts_check CHECK (attempts >= 1),
  CONSTRAINT cms_schedule_failures_code_check
    CHECK (code IN ('no_author', 'no_title', 'slug_taken', 'not_ready', 'temporary', 'unknown'))
);

-- Service role only, like the rest of the CMS tables.
ALTER TABLE public.cms_schedule_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_schedule_failures FROM anon, authenticated;
GRANT ALL ON public.cms_schedule_failures TO service_role;

COMMENT ON COLUMN public.cms_content.schedule_error IS
  'Code of the failed schedule the admin still has to see (cms_schedule_failures.code), or null.';

-- What a failed publish means for the schedule. 'temporary' is worth another
-- try: a lost connection, a deadlock or serialization failure, too few
-- resources, a lock that didn't come free, a server that is restarting or
-- can't reach its disk.
CREATE FUNCTION public.cms_schedule_error_code(p_sqlstate text, p_message text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_message LIKE 'cms_invalid: at least one author%' THEN 'no_author'
    WHEN p_message LIKE 'cms_invalid: a title is required%' THEN 'no_title'
    WHEN p_message LIKE 'cms_invalid: the slug is already used%' THEN 'slug_taken'
    WHEN p_sqlstate = '23505' AND p_message LIKE '%slug%' THEN 'slug_taken'
    WHEN p_message LIKE 'cms_invalid: %' OR p_sqlstate = '23514' THEN 'not_ready'
    WHEN left(p_sqlstate, 2) IN ('08', '40', '53', '57', '58') OR p_sqlstate = '55P03' THEN 'temporary'
    ELSE 'unknown'
  END;
$$;

-- Rewritten from its definition in 20261014120200; it returns two columns
-- more, so it has to be dropped first.
--
-- The rest-api scheduler's tick: publish every scheduled post whose time has
-- come, on behalf of whoever scheduled it. SKIP LOCKED makes two schedulers
-- (or a scheduler and an admin pressing Publish) safe: each post is taken by
-- exactly one transaction.
--
-- A post that hits a temporary error stays scheduled and is due again after
-- 1, 2, 4 and 4 minutes. The fifth failure, or any other error, turns it back
-- into a draft with schedule_error set. All of it is kept here, so a restart
-- of the scheduler doesn't lose count, and every time is the database's.
--
-- lock_timeout: a post someone else holds on to counts as a temporary error
-- of that post, instead of running the whole batch into the statement timeout.
--
-- One row per post handled. error is the code, detail the database's own
-- words (for our error reports only), retry_at the next try when there is one.
DROP FUNCTION public.cms_claim_due_scheduled(integer);
CREATE FUNCTION public.cms_claim_due_scheduled(p_limit integer DEFAULT 20)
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
SET search_path = public
SET lock_timeout = '2s'
AS $$
#variable_conflict use_column
DECLARE
  r record;
  f cms_schedule_failures;
  v_attempts integer;
BEGIN
  FOR r IN
    SELECT c.id, c.lock_version, c.scheduled_by, c.publish_at
    FROM cms_content c
    WHERE c.status = 'scheduled' AND c.deleted_at IS NULL AND c.publish_at <= now()
      AND NOT EXISTS (
        SELECT 1 FROM cms_schedule_failures w
        WHERE w.content_id = c.id AND w.publish_at = c.publish_at AND w.retry_at > now()
      )
    ORDER BY c.publish_at
    LIMIT p_limit
    FOR UPDATE OF c SKIP LOCKED
  LOOP
    SELECT * INTO f FROM cms_schedule_failures w WHERE w.content_id = r.id AND w.publish_at = r.publish_at;
    -- Read again now that the post is ours: another scheduler may have tried
    -- it between this one's look at the list and its lock.
    CONTINUE WHEN f.retry_at > now();

    content_id := r.id;
    scheduled_by := r.scheduled_by;
    ok := true;
    result := NULL;
    error := NULL;
    detail := NULL;
    retry_at := NULL;
    BEGIN
      result := cms_publish(r.id, r.scheduled_by, r.lock_version, false);
      DELETE FROM cms_schedule_failures w WHERE w.content_id = r.id;
    EXCEPTION WHEN OTHERS THEN
      ok := false;
      result := NULL;
      error := cms_schedule_error_code(SQLSTATE, SQLERRM);
      detail := SQLERRM;
      v_attempts := coalesce(f.attempts, 0) + 1;
      IF error = 'temporary' AND v_attempts < 5 THEN
        retry_at := now() + make_interval(mins => least(2 ^ (v_attempts - 1), 4)::integer);
      ELSE
        UPDATE cms_content c SET
          status = 'draft',
          publish_at = NULL,
          scheduled_by = NULL,
          schedule_error = error,
          lock_version = c.lock_version + 1
        WHERE c.id = r.id;
      END IF;
      INSERT INTO cms_schedule_failures (content_id, publish_at, attempts, retry_at, code)
      VALUES (r.id, r.publish_at, v_attempts, retry_at, error)
      ON CONFLICT ON CONSTRAINT cms_schedule_failures_pkey DO UPDATE SET
        publish_at = EXCLUDED.publish_at, attempts = EXCLUDED.attempts, retry_at = EXCLUDED.retry_at,
        code = EXCLUDED.code, failed_at = now();
    END;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Rewritten from its definition in 20261014120200, with schedule_error added:
-- a post that comes back out of the trash is a plain draft, not a failed
-- schedule.
CREATE OR REPLACE FUNCTION public.cms_trash(p_content_id uuid, p_actor uuid, p_expected_lock_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c cms_content;
  prev cms_content_published;
BEGIN
  c := cms_lock_content(p_content_id, p_expected_lock_version);

  DELETE FROM cms_content_published WHERE content_id = c.id RETURNING * INTO prev;

  UPDATE cms_content SET
    status = 'draft',
    publish_at = NULL,
    scheduled_by = NULL,
    schedule_error = NULL,
    deleted_at = now(),
    lock_version = lock_version + 1,
    updated_by = coalesce(p_actor, updated_by)
  WHERE id = c.id;

  UPDATE cms_preview_tokens SET revoked_at = now() WHERE content_id = c.id AND revoked_at IS NULL;

  RETURN jsonb_build_object('before', CASE WHEN prev.content_id IS NULL THEN NULL ELSE cms_published_footprint(prev) END);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_schedule_error_code(text, text) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_claim_due_scheduled(integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_trash(uuid, uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_schedule_error_code(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_claim_due_scheduled(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_trash(uuid, uuid, integer) TO service_role;

-- The few posts that failed before this: raw text to a code, and the missed
-- time off the draft.
INSERT INTO public.cms_schedule_failures (content_id, publish_at, code, failed_at)
SELECT c.id, c.publish_at,
  public.cms_schedule_error_code(CASE WHEN c.schedule_error LIKE 'duplicate key%' THEN '23505' ELSE '' END, c.schedule_error),
  c.updated_at
FROM public.cms_content c
WHERE c.schedule_error IS NOT NULL AND c.status = 'draft' AND c.deleted_at IS NULL AND c.publish_at IS NOT NULL;

UPDATE public.cms_content c SET
  publish_at = NULL,
  scheduled_by = NULL,
  schedule_error = CASE WHEN c.deleted_at IS NULL THEN
    public.cms_schedule_error_code(CASE WHEN c.schedule_error LIKE 'duplicate key%' THEN '23505' ELSE '' END, c.schedule_error)
  END
WHERE c.schedule_error IS NOT NULL AND c.status = 'draft';
