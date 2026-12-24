-- StreamWizard Live: one row per streaming session a phone opens.
--
-- rest-api creates the row after it has checked the stream key (active, owned by
-- the caller, owner holds a plan) and gives the phone the wire id and the
-- session secret. The ingest node looks the session up by wire id and gets the
-- same secret, so both ends derive the same keys. The secret is stored encrypted
-- with the token keyring (@repo/supabase/crypto).
--
-- A session is over once it expires, is ended by its owner, or is revoked: by a
-- newer session for the same key, because the key was rotated or turned off (the
-- trigger below), or because its ingest node was deleted (20270227100200).

SET lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The 64-bit session id on the wire, as 16 lowercase hex characters.
  wire_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  key_id uuid NOT NULL REFERENCES public.ingest_stream_keys (id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL,
  secret_iv text NOT NULL,
  secret_tag text NOT NULL,
  protocol_version smallint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  ended_at timestamptz,
  revoked_at timestamptz,
  created_ip inet,
  -- The delay the phone picked. null: rest-api answers its default.
  latency_ms integer,
  -- How far the ingest may let the delay grow. null: it doesn't grow.
  latency_max_ms integer,
  -- The ingest node rest-api sent the phone to. Only that node may serve the
  -- session. null: any node may (no node came from the database), or the node was
  -- deleted, which revoked the session if it was open.
  node_id uuid REFERENCES public.ingest_nodes (id) ON DELETE SET NULL,
  CONSTRAINT live_sessions_wire_id_key UNIQUE (wire_id),
  CONSTRAINT live_sessions_wire_id_check CHECK (wire_id ~ '^[0-9a-f]{16}$' AND wire_id <> '0000000000000000'),
  CONSTRAINT live_sessions_protocol_version_check CHECK (protocol_version >= 1),
  CONSTRAINT live_sessions_expires_at_check CHECK (expires_at > created_at),
  CONSTRAINT live_sessions_latency_ms_check CHECK (latency_ms BETWEEN 800 AND 10000),
  -- The ingest and the app refuse anything else.
  CONSTRAINT live_sessions_latency_max_ms_check CHECK (
    latency_max_ms IS NULL
    OR (latency_ms IS NOT NULL AND latency_ms <= latency_max_ms AND latency_max_ms <= 10000)
  )
);

COMMENT ON TABLE public.live_sessions IS
  'Streaming sessions of the StreamWizard Live phone apps, with their encrypted secrets. Service role only.';

-- Backs the user foreign key (account deletes) and the user's open sessions.
CREATE INDEX IF NOT EXISTS live_sessions_user_id_idx ON public.live_sessions (user_id);
-- Backs the key foreign key and "revoke this key's open sessions".
CREATE INDEX IF NOT EXISTS live_sessions_key_id_idx ON public.live_sessions (key_id);
-- Backs the node foreign key (node deletes).
CREATE INDEX IF NOT EXISTS live_sessions_node_id_idx ON public.live_sessions (node_id) WHERE node_id IS NOT NULL;
-- Backs the clean-up (20270227100400).
CREATE INDEX IF NOT EXISTS live_sessions_expires_at_idx ON public.live_sessions (expires_at);

-- Service role only: RLS on, no policies, no grants to anon or authenticated.
-- The table holds session secrets.
ALTER TABLE public.live_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_sessions TO service_role;

-- Opens a session for a stream key: locks the key row, checks it is still the
-- same active key of the same user, revokes the key's open sessions and inserts
-- the new one, in one transaction. Locking the key makes concurrent creates for
-- one key take turns, so at most one session per key stays open, and a rotation
-- that lands between rest-api's key check and this call is seen here:
-- p_stream_key_hash is the hash rest-api read, compared under the lock. Returns
-- no row when the key changed or was turned off meanwhile. NO KEY: an ingest
-- session for the same key (its foreign key locks the row too) needn't wait.
--
-- 86400 seconds is the protocol's longest lifetime: the ingest node cuts off an
-- expiry further ahead and forgets spent session ids after 24 hours.
--
-- rest-api (service role) is the only caller.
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
  p_latency_max_ms integer DEFAULT NULL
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

  UPDATE public.live_sessions s
  SET revoked_at = now()
  WHERE s.key_id = p_key_id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  RETURN QUERY
  INSERT INTO public.live_sessions AS s
    (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip,
     expires_at, latency_ms, node_id, latency_max_ms)
  VALUES
    (p_wire_id, p_user_id, p_key_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
     now() + p_lifetime_s * interval '1 second', p_latency_ms, p_node_id, p_latency_max_ms)
  RETURNING s.wire_id, s.expires_at, s.latency_ms, s.latency_max_ms;
END;
$$;

REVOKE ALL ON FUNCTION public.create_live_session(
  uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_live_session(
  uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer
) TO service_role;

-- Renews one of the user's sessions in place, so a stream can run past the
-- longest lifetime: same wire id, same secret. expires_at becomes now() plus the
-- lifetime, so a session is never more than one lifetime ahead (a shorter
-- lifetime can bring it closer). Only a session that is the user's, not ended,
-- not revoked, not yet expired, and whose key is still the user's active key.
-- Returns no row otherwise, the same for every case. The plan check is
-- rest-api's. rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION public.renew_live_session(p_wire_id text, p_user_id uuid, p_lifetime_s integer)
RETURNS TABLE (wire_id text, expires_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
    RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  UPDATE public.live_sessions AS s
  SET expires_at = now() + p_lifetime_s * interval '1 second'
  FROM public.ingest_stream_keys k
  WHERE s.wire_id = p_wire_id
    AND s.user_id = p_user_id
    AND s.ended_at IS NULL
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND k.id = s.key_id
    AND k.user_id = p_user_id
    AND k.is_active
  RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_live_session(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_live_session(text, uuid, integer) TO service_role;

-- A rotated key, or one that is turned off, ends what runs on it: its open live
-- sessions are revoked and its open ingest sessions end, so an ingest node stops
-- them at its next check. Turning off covers a lost plan too (a plan change
-- turns the owner's keys off).
--
-- Security invoker: only the service role and postgres write
-- ingest_stream_keys, and both may write these two tables.
CREATE OR REPLACE FUNCTION public.revoke_live_sessions_for_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.live_sessions s
  SET revoked_at = now()
  WHERE s.key_id = NEW.id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  UPDATE public.ingest_sessions i
  SET ended_at = now()
  WHERE i.key_id = NEW.id
    AND i.ended_at IS NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_live_sessions_for_key() FROM PUBLIC, anon, authenticated;

-- No "UPDATE OF <columns>": that list is compared with the columns the
-- statement names, and a write of a new key can leave the hash to the trigger
-- ingest_stream_keys_hash_key. The WHEN condition sees the row as it is stored.
CREATE OR REPLACE TRIGGER ingest_stream_keys_revoke_live_sessions
  AFTER UPDATE ON public.ingest_stream_keys
  FOR EACH ROW
  WHEN (NEW.stream_key_hash IS DISTINCT FROM OLD.stream_key_hash OR (OLD.is_active AND NOT NEW.is_active))
  EXECUTE FUNCTION public.revoke_live_sessions_for_key();

RESET lock_timeout;
