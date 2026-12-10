-- Live data retention (SW-541; the rest is in 20261208140000_data_retention).
-- live_sessions rows hold the encrypted session secret and the phone's IP:
-- deleted 30 days after they expired (an ended or revoked session expires
-- too, so expires_at bounds every row). obs_plugin_instances keep the row
-- (it is the device's token) but forget last_ip 30 days after last use.
-- At most p_batch rows per table per run; pg_cron runs it every 15 minutes.

CREATE INDEX IF NOT EXISTS "live_sessions_expires_at_idx"
    ON "public"."live_sessions" ("expires_at");

CREATE OR REPLACE FUNCTION public.purge_live_retention(p_batch integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sessions integer;
  v_ips integer;
BEGIN
  DELETE FROM public.live_sessions WHERE id IN (
    SELECT id FROM public.live_sessions
    WHERE expires_at < now() - interval '30 days' LIMIT p_batch);
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  -- A few rows per user: no index needed.
  UPDATE public.obs_plugin_instances SET last_ip = NULL
  WHERE last_ip IS NOT NULL
    AND COALESCE(last_used_at, created_at) < now() - interval '30 days';
  GET DIAGNOSTICS v_ips = ROW_COUNT;

  RETURN jsonb_build_object('live_sessions', v_sessions, 'obs_plugin_instances_last_ip', v_ips);
END;
$$;

ALTER FUNCTION public.purge_live_retention(integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_live_retention(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_live_retention(integer) TO service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-live-retention',
    '*/15 * * * *',
    $$ SELECT public.purge_live_retention(); $$
);
