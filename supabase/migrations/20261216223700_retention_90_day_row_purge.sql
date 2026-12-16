-- 90-day retention for logs, ingest history and feedback (GDPR review, F5;
-- Art. 5(1)(e)). Whole rows older than 90 days are deleted once a day:
--
--   ingest_sessions (with remote_ip), ingest_session_stats   started_at / recorded_at
--   system_events, platform_events                             created_at
--   discord_settings_audit, alert_events                       created_at
--   feedback                                                   created_at
--   obs_beta_feedback                                          last write (submitted_at or updated_at)
--
-- Two tables are trimmed instead of deleted:
--   setup_blocker_responses: the free-text `details` goes 90 days after the
--     answer. The row stays: it is what keeps the dashboard card from asking
--     again, and the chosen answer is a fixed option, not something typed.
--   backup_events: purge_backup_events goes from 180 to 90 days.
--
-- Left out on purpose: stream_events (its own migration), Discord activity
-- and member tables (deleted when the member leaves), and testimonials
-- (published quotes, removed by hand or with the account).
--
-- purge-platform-event-message-text (30 days) stays: it strips message text
-- long before the row itself goes.

CREATE INDEX IF NOT EXISTS "ingest_sessions_started_at_idx"
    ON "public"."ingest_sessions" ("started_at");
CREATE INDEX IF NOT EXISTS "ingest_session_stats_recorded_at_idx"
    ON "public"."ingest_session_stats" ("recorded_at");
CREATE INDEX IF NOT EXISTS "discord_settings_audit_created_at_idx"
    ON "public"."discord_settings_audit" ("created_at");

CREATE OR REPLACE FUNCTION public.purge_rows_past_retention()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cutoff timestamptz := now() - interval '90 days';
BEGIN
  -- Stats first: the session delete would cascade to them anyway, but stats
  -- of a session that started earlier and ran on are dated on their own.
  DELETE FROM public.ingest_session_stats WHERE recorded_at < v_cutoff;
  -- A session that never got an end time (node crash) is dated by its start.
  DELETE FROM public.ingest_sessions WHERE COALESCE(ended_at, started_at) < v_cutoff;

  DELETE FROM public.system_events WHERE created_at < v_cutoff;
  DELETE FROM public.platform_events WHERE created_at < v_cutoff;
  DELETE FROM public.discord_settings_audit WHERE created_at < v_cutoff;
  DELETE FROM public.alert_events WHERE created_at < v_cutoff;

  DELETE FROM public.feedback WHERE created_at < v_cutoff;
  DELETE FROM public.obs_beta_feedback WHERE COALESCE(submitted_at, updated_at) < v_cutoff;
  UPDATE public.setup_blocker_responses
  SET details = NULL
  WHERE details IS NOT NULL AND answered_at < v_cutoff;
END;
$$;

ALTER FUNCTION public.purge_rows_past_retention() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_rows_past_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_rows_past_retention() TO service_role;

-- Body from 20260928140000_backup_monitoring.sql; only the interval changes.
CREATE OR REPLACE FUNCTION "public"."purge_backup_events"() RETURNS void
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = ''
    AS $$
        DELETE FROM public.backup_events WHERE received_at < now() - interval '90 days';
    $$;

ALTER FUNCTION "public"."purge_backup_events"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."purge_backup_events"() FROM PUBLIC, anon, authenticated;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-rows-past-retention',
    '53 3 * * *',
    $$ SELECT public.purge_rows_past_retention(); $$
);
