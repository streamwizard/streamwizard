-- Viewer event retention, part 2 (GDPR F1). stream_events rows name the
-- viewers who followed, subbed, cheered, redeemed or were banned. They feed the
-- VOD timeline, the stats pages and the credits and labels widgets, which look
-- at recent streams, so rows are deleted 90 days after they were written.
-- Stats for streams older than that lose their event counts.

CREATE OR REPLACE FUNCTION public.purge_old_stream_events()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  -- idx_stream_events_created_at covers this.
  DELETE FROM public.stream_events
  WHERE created_at < now() - interval '90 days';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.purge_old_stream_events() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_old_stream_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_stream_events() TO service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-stream-events',
    '33 4 * * *',
    $$ SELECT public.purge_old_stream_events(); $$
);
