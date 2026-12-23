-- Platform event queue (20260914210000): every event leaves the queue.
--
-- claim_platform_events     An event that was claimed 12 times and never got a
--                           result is marked failed instead of being handed
--                           out again. 12 is complete_platform_event's default
--                           limit; a claim counts an attempt, so the limit now
--                           holds whether the worker reports the failure or
--                           stops before it can. Failed events are deleted
--                           after 90 days (purge_data_past_retention).
-- complete_platform_event   The retry delay is capped before it becomes an
--                           interval: 5 s doubling, 30 minutes at most, for
--                           any number of attempts.
-- release_platform_event_locks  Clears leases that have run out. A lease that
--                           is still running belongs to a worker that is
--                           still posting, and stays.
--
-- Signatures and grants stay as they are (service role only). All three now
-- run with an empty search_path.

CREATE OR REPLACE FUNCTION public.claim_platform_events(p_limit integer, p_lease_seconds integer)
RETURNS SETOF public.platform_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- The same limit as complete_platform_event's p_max_attempts default.
  c_max_attempts CONSTANT integer := 12;
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT id FROM public.platform_events
    WHERE status = 'pending'
      AND next_attempt_at <= now()
      AND (locked_until IS NULL OR locked_until < now())
    ORDER BY id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ),
  taken AS (
    -- A due event at the limit was claimed that often and never completed:
    -- it gives up here. The others get a lease and count an attempt.
    UPDATE public.platform_events e
    SET status = CASE WHEN e.attempts >= c_max_attempts THEN 'failed' ELSE e.status END,
        locked_until = CASE WHEN e.attempts >= c_max_attempts THEN NULL
                            ELSE now() + make_interval(secs => p_lease_seconds) END,
        attempts = CASE WHEN e.attempts >= c_max_attempts THEN e.attempts ELSE e.attempts + 1 END,
        last_error = CASE WHEN e.attempts >= c_max_attempts
                          THEN left(concat_ws(': ', 'No result after ' || e.attempts || ' attempts', e.last_error), 1000)
                          ELSE e.last_error END
    FROM due
    WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT * FROM taken WHERE taken.status = 'pending';
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_platform_event(
  p_id bigint,
  p_status text,
  p_discord_message_id text DEFAULT NULL,
  p_error text DEFAULT NULL,
  p_max_attempts integer DEFAULT 12
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_status IN ('delivered', 'skipped') THEN
    UPDATE public.platform_events
    SET status = p_status,
        delivered_at = now(),
        discord_message_id = p_discord_message_id,
        last_error = p_error,
        locked_until = NULL
    WHERE id = p_id;
  ELSIF p_status = 'failed' THEN
    UPDATE public.platform_events
    SET status = CASE WHEN attempts >= p_max_attempts THEN 'failed' ELSE 'pending' END,
        -- 5 s doubling. The exponent is capped first (5 * 2^9 s is already
        -- past 30 minutes), so the delay fits an interval at any attempt count.
        next_attempt_at = now() + make_interval(
          secs => LEAST(5 * power(2, LEAST(GREATEST(attempts - 1, 0), 9)), 1800)
        ),
        last_error = left(p_error, 1000),
        locked_until = NULL
    WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Unknown platform event status: %', p_status;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_platform_event_locks()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.platform_events SET locked_until = NULL
  WHERE status = 'pending' AND locked_until IS NOT NULL AND locked_until < now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
