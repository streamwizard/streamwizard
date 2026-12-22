-- CMS: a scheduled post goes through the publish checks again before it goes live (SW-638).
--
-- The checks ran when a post was scheduled, and it stays editable after that.
-- They are TypeScript (@repo/cms, publish/check-row.ts) and look things up, so
-- rest-api runs them between two calls: cms_due_scheduled says which posts are
-- due and at which version, cms_finish_scheduled publishes that version or
-- records why it didn't go live.

-- What the checks found, in the words the Checks tab uses. Empty for a failure
-- that isn't about the post.
ALTER TABLE public.cms_schedule_failures
  ADD COLUMN problems text[] NOT NULL DEFAULT '{}',
  -- New code: too_new, written by a newer version of the editor than the scheduler can read.
  DROP CONSTRAINT cms_schedule_failures_code_check,
  ADD CONSTRAINT cms_schedule_failures_code_check
    CHECK (code IN ('no_author', 'no_title', 'slug_taken', 'not_ready', 'temporary', 'too_new', 'unknown'));

-- The scheduled posts whose time has come, the oldest first, without those that
-- wait for their next try. Takes nothing: cms_finish_scheduled looks again.
CREATE FUNCTION public.cms_due_scheduled(p_limit integer)
RETURNS TABLE (content_id uuid, lock_version integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT c.id, c.lock_version
  FROM public.cms_content c
  WHERE c.status = 'scheduled' AND c.deleted_at IS NULL AND c.publish_at <= now()
    AND NOT EXISTS (
      SELECT 1 FROM public.cms_schedule_failures w
      WHERE w.content_id = c.id AND w.publish_at = c.publish_at AND w.retry_at > now()
    )
  ORDER BY c.publish_at, c.id
  LIMIT p_limit;
$$;

-- Finishes one due post, on behalf of whoever scheduled it. p_lock_version is
-- the version that was checked. p_outcome is 'passed', and then the post is
-- published, or why not: a code of cms_schedule_failures, with what the checks
-- found in p_problems.
--
-- No row comes back, and nothing happens, when the post isn't there to finish:
-- it changed since the check, another scheduler had it first, or someone is
-- saving it right now. If it is still due, the next tick checks it again.
--
-- 'temporary' and 'too_new' leave the post scheduled, due again after 1, 2, 4
-- and 4 minutes. The fifth failure, or any other code, turns it back into a
-- draft with schedule_error set. What is live under the same post isn't
-- touched. All of it is kept here, so a restart of the scheduler doesn't lose
-- count, and every time is the database's.
--
-- error is the code, detail the database's own words (for our error reports
-- only), retry_at the next try when there is one.
CREATE FUNCTION public.cms_finish_scheduled(
  p_content_id uuid,
  p_lock_version integer,
  p_outcome text,
  p_problems text[] DEFAULT '{}'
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
  WHERE p.id = p_content_id AND p.lock_version = p_lock_version
    AND p.status = 'scheduled' AND p.deleted_at IS NULL AND p.publish_at <= now()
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
      result := public.cms_publish(c.id, c.scheduled_by, c.lock_version, false);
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
        status = 'draft',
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

-- Rewritten from its definition in 20261223170000, on top of the two above so
-- the rules for a failure are in one place. It publishes without the
-- TypeScript checks. Only a rest-api from before this migration calls it, while
-- the new one is being deployed; a later migration can drop it.
CREATE OR REPLACE FUNCTION public.cms_claim_due_scheduled(p_limit integer DEFAULT 20)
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
DECLARE
  due record;
BEGIN
  FOR due IN SELECT d.content_id AS id, d.lock_version AS version FROM public.cms_due_scheduled(p_limit) d LOOP
    RETURN QUERY SELECT * FROM public.cms_finish_scheduled(due.id, due.version, 'passed');
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_due_scheduled(integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_finish_scheduled(uuid, integer, text, text[]) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_claim_due_scheduled(integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_due_scheduled(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_finish_scheduled(uuid, integer, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_claim_due_scheduled(integer) TO service_role;
