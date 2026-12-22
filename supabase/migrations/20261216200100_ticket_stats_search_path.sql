-- The ticket_stats_* functions are SECURITY DEFINER, so they get an empty
-- search_path (their bodies already schema-qualify every table), and execute
-- stays with service_role only. The revoke repeats
-- 20260918170000_discord_ticket_feedback_stats.sql so the grants are pinned
-- here too, whatever default privileges did in between.

DO $$
DECLARE fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY['ticket_stats_summary', 'ticket_stats_by_day', 'ticket_stats_by_category'] LOOP
        EXECUTE format('ALTER FUNCTION public.%I(text, timestamptz, timestamptz) SET search_path = %L', fn, '');
        EXECUTE format('REVOKE ALL ON FUNCTION public.%I(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated', fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(text, timestamptz, timestamptz) TO service_role', fn);
    END LOOP;
END $$;
