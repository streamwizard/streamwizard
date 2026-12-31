-- Closes and empties the queues nobody looks after any more. The rule of a day
-- is for a queue that was opened without a stream. It also counted for one that
-- was open longer than that when its stream dropped, so everybody in it lost
-- their place at once. Every queue is now kept for 30 minutes after its stream.
CREATE OR REPLACE FUNCTION public.close_left_viewer_queues()
 RETURNS SETOF uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH left_behind AS (
    SELECT q.user_id
    FROM public.viewer_queues q
    LEFT JOIN public.integrations_twitch i ON i.user_id = q.user_id
    LEFT JOIN public.broadcaster_live_status l ON l.broadcaster_id = i.twitch_user_id
    WHERE (q.is_open OR EXISTS (SELECT 1 FROM public.viewer_queue_entries e WHERE e.user_id = q.user_id))
      AND l.is_live IS NOT TRUE
      AND ((q.opened_at < now() - interval '24 hours' AND (l.stream_ended_at IS NULL OR l.stream_ended_at <= q.opened_at))
        OR (l.stream_ended_at > q.opened_at AND l.stream_ended_at < now() - interval '30 minutes'))
    FOR UPDATE OF q SKIP LOCKED
  ), emptied AS (
    DELETE FROM public.viewer_queue_entries e USING left_behind b WHERE e.user_id = b.user_id
  )
  UPDATE public.viewer_queues q SET is_open = false FROM left_behind b WHERE q.user_id = b.user_id RETURNING q.user_id
$function$;
