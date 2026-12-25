-- How long StreamWizard Live keeps its sessions and addresses.
--
-- live_sessions: 30 days after they expired. An ended or revoked session expires
-- too, so expires_at covers every row. The secret and the phone's IP address go
-- with the row; ingest_sessions keeps the history of the stream itself.
-- plugin_sessions: 7 days after they ended, were revoked or expired. Nothing
-- reads them after that; the 7 days are for looking into a problem.
-- obs_plugin_instances: the row stays (it is the plugin's token), its last_ip
-- goes 30 days after the last use.

-- At most p_batch sessions per run, like purge_data_past_retention.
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
  DELETE FROM public.live_sessions WHERE id = ANY (ARRAY(
    SELECT id FROM public.live_sessions
    WHERE expires_at < now() - interval '30 days'
    ORDER BY expires_at LIMIT p_batch));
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
REVOKE ALL ON FUNCTION public.purge_live_retention(integer) FROM PUBLIC, anon, authenticated, service_role;

-- Returns how many sessions it deleted. Once a day, over a small table: no index
-- on the times.
CREATE OR REPLACE FUNCTION public.purge_old_plugin_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.plugin_sessions s
  WHERE s.expires_at < now() - interval '7 days'
     OR s.ended_at < now() - interval '7 days'
     OR s.revoked_at < now() - interval '7 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

ALTER FUNCTION public.purge_old_plugin_sessions() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_old_plugin_sessions() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule(
    'purge-live-retention',
    '*/15 * * * *',
    $$ SELECT public.purge_live_retention(); $$
);
SELECT cron.schedule(
    'purge-plugin-sessions',
    '23 3 * * *',
    $$ SELECT public.purge_old_plugin_sessions(); $$
);
