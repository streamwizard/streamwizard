-- StreamWizard Live on the ingest tables.
--
-- 1. ingest_sessions.live_session_id: the live session a 'swl' row serves.
--    rest-api ends the calling node's open row of a live session before it opens
--    a new one, and the partial unique index keeps it to one open row per live
--    session and node, so a call that is repeated after a lost answer leaves no
--    second open row. Per node: a node never ends another node's row, so an old
--    row on a node that is gone must not block the session on the next node.
-- 2. ingest_stream_keys: after how long without video a stream counts as poor,
--    gone and back again. NULL: the ingest's default, and rest-api leaves it out
--    of the node's session lookup.
-- 3. ingest_stream_keys: an optional SRT passphrase per key.
--
-- Every new column is empty in every row, so the constraints have nothing to
-- check and are valid from the start.

SET lock_timeout = '10s';

-- A deleted live session keeps its ingest history (SET NULL).
ALTER TABLE public.ingest_sessions
  ADD COLUMN IF NOT EXISTS live_session_id uuid
    CONSTRAINT ingest_sessions_live_session_id_fkey REFERENCES public.live_sessions (id) ON DELETE SET NULL;

-- Not concurrently: no row has a live session yet, so both start empty, and the
-- table keeps 90 days of streams.
CREATE UNIQUE INDEX IF NOT EXISTS ingest_sessions_open_live_session_idx
  ON public.ingest_sessions (live_session_id, node_id)
  WHERE live_session_id IS NOT NULL AND ended_at IS NULL;
-- Backs the foreign key (live session deletes).
CREATE INDEX IF NOT EXISTS ingest_sessions_live_session_id_idx
  ON public.ingest_sessions (live_session_id)
  WHERE live_session_id IS NOT NULL;

-- The ingest's rules: degraded 100..10000 ms, down above degraded and at most
-- 60000, back 0..60000. A NULL column takes the ingest's default (degraded 500,
-- down 3000), which the down > degraded check uses, so a row can't hold a set
-- the ingest would refuse (it would fall back to all three defaults).
--
-- The passphrase is stored encrypted with the token keyring, like output keys:
-- the ingest hands it to the SRT library, so a hash won't do. libsrt takes 10 to
-- 79 characters; the query module checks that before it encrypts
-- (packages/supabase/src/queries/ingest/srt-passphrase.ts).
ALTER TABLE public.ingest_stream_keys
  ADD COLUMN IF NOT EXISTS outage_degraded_ms integer,
  ADD COLUMN IF NOT EXISTS outage_down_ms integer,
  ADD COLUMN IF NOT EXISTS outage_back_ms integer,
  ADD COLUMN IF NOT EXISTS srt_passphrase_ciphertext text,
  ADD COLUMN IF NOT EXISTS srt_passphrase_iv text,
  ADD COLUMN IF NOT EXISTS srt_passphrase_tag text,
  DROP CONSTRAINT IF EXISTS ingest_stream_keys_outage_check,
  ADD CONSTRAINT ingest_stream_keys_outage_check CHECK (
    (outage_degraded_ms IS NULL OR outage_degraded_ms BETWEEN 100 AND 10000)
    AND (outage_down_ms IS NULL OR outage_down_ms <= 60000)
    AND COALESCE(outage_down_ms, 3000) > COALESCE(outage_degraded_ms, 500)
    AND (outage_back_ms IS NULL OR outage_back_ms BETWEEN 0 AND 60000)
  ),
  DROP CONSTRAINT IF EXISTS ingest_stream_keys_srt_passphrase_check,
  ADD CONSTRAINT ingest_stream_keys_srt_passphrase_check CHECK (
    num_nonnulls(srt_passphrase_ciphertext, srt_passphrase_iv, srt_passphrase_tag) IN (0, 3)
  );

COMMENT ON COLUMN public.ingest_stream_keys.srt_passphrase_ciphertext IS
  'SRT passphrase, AES-256-GCM (@repo/supabase/crypto), with srt_passphrase_iv and srt_passphrase_tag. null: none. Service role only.';

-- No grant for any of these: signed-in users read a fixed list of this table's
-- columns (20270216100000), and none of the new ones is on it.

RESET lock_timeout;
