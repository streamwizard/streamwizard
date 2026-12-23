-- The 12-month ticket purge also removes what the opener wrote when opening
-- the ticket, who opened it and who was added to it.
--
-- Until now it deleted the messages, the timeline, the form answers, the close
-- reason and the feedback comment. The subject and description are the
-- opener's own text too, and the opener and the members name people. After
-- this the row that stays holds the number, category, product, priority, the
-- dates, how it closed, the rating and which staff member handled it.
--
-- Same body as 20260918170000_discord_ticket_feedback_stats.sql plus the
-- members, the opener and their text. search_path is empty now; every name
-- was schema-qualified already.
CREATE OR REPLACE FUNCTION public.purge_old_discord_ticket_transcripts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH expired AS (
    SELECT id FROM public.discord_tickets
    WHERE status = 'closed'
      AND closed_at < now() - interval '12 months'
      AND transcript_purged_at IS NULL
  ), purged_messages AS (
    DELETE FROM public.discord_ticket_messages WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_events AS (
    DELETE FROM public.discord_ticket_events WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_answers AS (
    DELETE FROM public.discord_ticket_answers WHERE ticket_id IN (SELECT id FROM expired)
  ), purged_members AS (
    DELETE FROM public.discord_ticket_members WHERE ticket_id IN (SELECT id FROM expired)
  )
  UPDATE public.discord_tickets
  SET transcript_purged_at = now(), close_reason = NULL, feedback_comment = NULL,
      subject = 'Removed', description = '', references_message_url = NULL,
      opener_discord_user_id = 'deleted', opener_name = 'Removed', opener_user_id = NULL,
      close_requested_by = NULL
  WHERE id IN (SELECT id FROM expired);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.purge_old_discord_ticket_transcripts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.purge_old_discord_ticket_transcripts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_discord_ticket_transcripts() TO service_role;

-- Tickets the purge handled before this migration get the same treatment once.
-- Only tickets closed more than 12 months ago can be among them.
DELETE FROM public.discord_ticket_members
WHERE ticket_id IN (SELECT id FROM public.discord_tickets WHERE transcript_purged_at IS NOT NULL);

UPDATE public.discord_tickets
SET subject = 'Removed', description = '', references_message_url = NULL,
    opener_discord_user_id = 'deleted', opener_name = 'Removed', opener_user_id = NULL,
    close_requested_by = NULL
WHERE transcript_purged_at IS NOT NULL
  AND opener_discord_user_id <> 'deleted';
