-- stream_events rows are kept for 180 days instead of the 90 that
-- 20261216210100_stream_events_retention.sql set. The nightly
-- purge-stream-events job stays as it is and calls this function.
--
-- The privacy policy (section 5), the /analytics FAQ and
-- docs/compliance-workflows.md (1.3) name the period; change them together.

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
  WHERE created_at < now() - interval '180 days';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.purge_old_stream_events() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.purge_old_stream_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_stream_events() TO service_role;
