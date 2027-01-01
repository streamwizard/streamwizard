-- Two phones on one stream key took the stream from each other again and again:
-- each one's recovery opened a new session, which revoked the other's.
--
-- A phone now makes one id per stream when a person presses "Go live" and sends
-- it with every session it opens for that stream. When the app asks by itself
-- (p_recovering) and another stream has the key's open session, nothing changes
-- and the call fails with LS409. A person who presses "Go live" still takes over.

SET lock_timeout = '10s';

ALTER TABLE public.live_sessions ADD COLUMN IF NOT EXISTS stream_id uuid;

COMMENT ON COLUMN public.live_sessions.stream_id IS
  'The phone''s own id for the stream the session belongs to; the same for every session of one stream. null: the app sent none.';

-- Two more arguments make another function, and a call without them would fit
-- both. The new one takes the old one's calls: both arguments have a default.
DROP FUNCTION IF EXISTS public.create_live_session(
  uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer
);

-- As in 20270227100100, plus p_stream_id and p_recovering. The check for another
-- stream runs under the key's lock, so two phones asking at once take turns.
CREATE OR REPLACE FUNCTION public.create_live_session(
  p_user_id uuid,
  p_key_id uuid,
  p_stream_key_hash text,
  p_wire_id text,
  p_secret_ciphertext text,
  p_secret_iv text,
  p_secret_tag text,
  p_protocol_version smallint,
  p_created_ip inet DEFAULT NULL,
  p_lifetime_s integer DEFAULT 86400,
  p_latency_ms integer DEFAULT NULL,
  p_node_id uuid DEFAULT NULL,
  p_latency_max_ms integer DEFAULT NULL,
  p_stream_id uuid DEFAULT NULL,
  p_recovering boolean DEFAULT false
)
RETURNS TABLE (wire_id text, expires_at timestamptz, latency_ms integer, latency_max_ms integer)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
    RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
  END IF;
  IF p_latency_ms IS NOT NULL AND (p_latency_ms < 800 OR p_latency_ms > 10000) THEN
    RAISE EXCEPTION 'p_latency_ms must be 800..10000 ms' USING ERRCODE = '22023';
  END IF;
  IF p_latency_max_ms IS NOT NULL
     AND (p_latency_ms IS NULL OR p_latency_max_ms < p_latency_ms OR p_latency_max_ms > 10000) THEN
    RAISE EXCEPTION 'p_latency_max_ms must be p_latency_ms..10000 ms' USING ERRCODE = '22023';
  END IF;
  IF p_recovering AND p_stream_id IS NULL THEN
    RAISE EXCEPTION 'p_recovering needs p_stream_id' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.ingest_stream_keys k
  WHERE k.id = p_key_id
    AND k.user_id = p_user_id
    AND k.stream_key_hash = p_stream_key_hash
    AND k.is_active
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- A session without a stream id is another stream's too: this one sends its id.
  IF p_recovering AND EXISTS (
    SELECT 1
    FROM public.live_sessions s
    WHERE s.key_id = p_key_id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL
      AND s.expires_at > now()
      AND s.stream_id IS DISTINCT FROM p_stream_id
  ) THEN
    RAISE EXCEPTION 'another stream has the open session of this key' USING ERRCODE = 'LS409';
  END IF;

  UPDATE public.live_sessions s
  SET revoked_at = now()
  WHERE s.key_id = p_key_id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  RETURN QUERY
  INSERT INTO public.live_sessions AS s
    (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip,
     expires_at, latency_ms, node_id, latency_max_ms, stream_id)
  VALUES
    (p_wire_id, p_user_id, p_key_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
     now() + p_lifetime_s * interval '1 second', p_latency_ms, p_node_id, p_latency_max_ms, p_stream_id)
  RETURNING s.wire_id, s.expires_at, s.latency_ms, s.latency_max_ms;
END;
$$;

REVOKE ALL ON FUNCTION public.create_live_session(
  uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer, uuid, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_live_session(
  uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer, uuid, boolean
) TO service_role;

RESET lock_timeout;
