-- The admin log (SW-809): one row for everything an admin changes in web-admin,
-- and for each time they open a customer's screen or read an OBS password. Who,
-- what, for whom, when, and whether it worked. web-admin writes the rows
-- (src/lib/admin-log/logged.ts) and shows them on /admin-log.
--
-- What it holds is ids and fixed words, never something a person typed: a target
-- has no room for a space or an @. The user ids have no foreign key on purpose.
-- The row about a deleted account stays, with nothing but the id, and the row
-- that says who deleted it is written after the account is gone.
--
-- Rows go after a year, with the other logs. docs/compliance-workflows.md (1.3)
-- and the privacy policy (section 5) name the period; change them together.

CREATE TABLE public.admin_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z-]{1,40}\.[a-z-]{1,60}$'),
  subject_user_id uuid,
  target text CHECK (target ~ '^[A-Za-z0-9_.:/-]{1,200}$'),
  result text NOT NULL CHECK (result IN ('done', 'failed'))
);

COMMENT ON TABLE public.admin_actions IS
  'What admins did in web-admin: ids and fixed words only, kept for 1 year. Service role only.';
COMMENT ON COLUMN public.admin_actions.action IS 'A key of ADMIN_ACTIONS in apps/web-admin/src/lib/admin-log/actions.ts.';
COMMENT ON COLUMN public.admin_actions.subject_user_id IS 'The user it was about. Null when it was not about one.';
COMMENT ON COLUMN public.admin_actions.target IS 'The id of the thing it was done to: an instance, a post, a node.';

-- For the clean-up, and for the actions about one user, newest first.
CREATE INDEX admin_actions_created_at_idx ON public.admin_actions (created_at);
CREATE INDEX admin_actions_subject_user_id_id_idx ON public.admin_actions (subject_user_id, id)
  WHERE subject_user_id IS NOT NULL;

ALTER TABLE public.admin_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_actions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_actions TO service_role;

-- The body of 20261222181000_data_retention_more_tables.sql, with admin_actions
-- under "1 year".
CREATE OR REPLACE FUNCTION public.purge_data_past_retention(p_batch integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb := '{}'::jsonb;
  v_count integer;
BEGIN
  -- 1 day after it expired --------------------------------------------------
  -- Checked again on the delete: a row can be refreshed under the same key.
  DELETE FROM public.twitch_asset_cache WHERE cache_key = ANY (ARRAY(
    SELECT cache_key FROM public.twitch_asset_cache
    WHERE expires_at < now() - interval '1 day'
    ORDER BY expires_at LIMIT p_batch))
    AND expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('twitch_asset_cache', v_count);

  -- 30 days ---------------------------------------------------------------
  UPDATE public.ingest_sessions SET remote_ip = NULL WHERE id = ANY (ARRAY(
    SELECT id FROM public.ingest_sessions
    WHERE COALESCE(ended_at, started_at) < now() - interval '30 days'
      AND remote_ip IS NOT NULL
    ORDER BY COALESCE(ended_at, started_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_sessions_remote_ip', v_count);

  DELETE FROM public.ingest_session_stats WHERE id = ANY (ARRAY(
    SELECT id FROM public.ingest_session_stats
    WHERE recorded_at < now() - interval '30 days'
    ORDER BY recorded_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_session_stats', v_count);

  DELETE FROM public.system_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.system_events
    WHERE created_at < now() - interval '30 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('system_events', v_count);

  -- 30 days when delivered or skipped, 90 when failed ----------------------
  DELETE FROM public.platform_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.platform_events
    WHERE created_at < now() - interval '30 days'
      AND (status IN ('delivered', 'skipped')
           OR (status = 'failed' AND created_at < now() - interval '90 days'))
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('platform_events', v_count);

  -- 90 days ---------------------------------------------------------------
  -- Deleting a session cascades to its stats. Waiting until they are gone
  -- keeps the batch small, and keeps a session that is still sending.
  DELETE FROM public.ingest_sessions WHERE id = ANY (ARRAY(
    SELECT s.id FROM public.ingest_sessions s
    WHERE COALESCE(s.ended_at, s.started_at) < now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM public.ingest_session_stats st WHERE st.session_id = s.id)
    ORDER BY COALESCE(s.ended_at, s.started_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('ingest_sessions', v_count);

  DELETE FROM public.alert_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.alert_events
    WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('alert_events', v_count);

  DELETE FROM public.backup_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.backup_events
    WHERE received_at < now() - interval '90 days'
    ORDER BY received_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('backup_events', v_count);

  -- 180 days --------------------------------------------------------------
  DELETE FROM public.stream_events WHERE id = ANY (ARRAY(
    SELECT id FROM public.stream_events
    WHERE created_at < now() - interval '180 days'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('stream_events', v_count);

  -- 1 year ----------------------------------------------------------------
  DELETE FROM public.admin_actions WHERE id = ANY (ARRAY(
    SELECT id FROM public.admin_actions
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('admin_actions', v_count);

  DELETE FROM public.discord_settings_audit WHERE id = ANY (ARRAY(
    SELECT id FROM public.discord_settings_audit
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('discord_settings_audit', v_count);

  DELETE FROM public.feedback WHERE id = ANY (ARRAY(
    SELECT id FROM public.feedback
    WHERE created_at < now() - interval '1 year'
    ORDER BY created_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('feedback', v_count);

  DELETE FROM public.obs_beta_feedback WHERE user_id = ANY (ARRAY(
    SELECT user_id FROM public.obs_beta_feedback
    WHERE COALESCE(submitted_at, updated_at) < now() - interval '1 year'
    ORDER BY COALESCE(submitted_at, updated_at) LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('obs_beta_feedback', v_count);

  UPDATE public.setup_blocker_responses SET details = NULL WHERE user_id = ANY (ARRAY(
    SELECT user_id FROM public.setup_blocker_responses
    WHERE answered_at < now() - interval '1 year'
      AND details IS NOT NULL
    ORDER BY answered_at LIMIT p_batch));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_result := v_result || jsonb_build_object('setup_blocker_responses_details', v_count);

  RETURN v_result;
END;
$$;

-- Only the cron job (postgres) runs it. No app calls it.
ALTER FUNCTION public.purge_data_past_retention(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_data_past_retention(integer) FROM PUBLIC, anon, authenticated, service_role;
