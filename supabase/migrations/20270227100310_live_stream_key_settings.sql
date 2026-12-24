-- Settings per stream key for the ingest:
--
-- 1. After how long without video a stream counts as poor, gone and back again.
--    NULL: the ingest's default, and rest-api leaves it out of the node's session
--    lookup.
-- 2. An optional SRT passphrase.
--
-- Every new column is empty in every row, so the constraints have nothing to
-- check and are valid from the start.

SET lock_timeout = '10s';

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
