-- Ingest keys at rest, step 1 of 2.
--
-- ingest_stream_keys: the server only ever needs to check a stream key, so it
-- keeps a SHA-256 hash (hex) and the first 8 characters to tell keys apart.
-- The dashboard shows the full key once, when it is created or rotated.
-- Existing keys are hashed here, so encoders keep streaming with the key they
-- already have.
--
-- ingest_output_keys: rest-api hands the output key to the ingest node and the
-- dashboard puts it in the OBS Media Source URL, so it must stay readable. It
-- moves to AES-256-GCM columns written with the token keyring
-- (@repo/supabase/crypto). SQL can't hold that key, so existing rows are
-- encrypted by rest-api's `reencrypt-secrets` script after this deploys; until
-- then the code falls back to the plaintext column.
--
-- Step 2, a later migration once this code is live everywhere and the script
-- has run: clear and drop ingest_stream_keys.stream_key and
-- ingest_output_keys.output_key, and drop the trigger below. Until then the
-- trigger keeps the hash right for any writer that still sends a plaintext key
-- (the previous deploy during rollout, local dev scripts).

-- ── Stream keys: hash ─────────────────────────────────────────────────────────

ALTER TABLE public.ingest_stream_keys
  ADD COLUMN IF NOT EXISTS stream_key_hash text,
  ADD COLUMN IF NOT EXISTS stream_key_prefix text;

ALTER TABLE public.ingest_stream_keys ALTER COLUMN stream_key DROP NOT NULL;

-- One key per user today, so a single statement is fine here.
UPDATE public.ingest_stream_keys
SET stream_key_hash = encode(sha256(convert_to(stream_key, 'UTF8')), 'hex'),
    stream_key_prefix = left(stream_key, 8)
WHERE stream_key IS NOT NULL AND stream_key_hash IS NULL;

CREATE OR REPLACE FUNCTION public.ingest_stream_keys_hash_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.stream_key IS NOT NULL THEN
    NEW.stream_key_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(NEW.stream_key, 'UTF8')), 'hex');
    NEW.stream_key_prefix := pg_catalog.left(NEW.stream_key, 8);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_stream_keys_hash_key() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS ingest_stream_keys_hash_key ON public.ingest_stream_keys;
CREATE TRIGGER ingest_stream_keys_hash_key
  BEFORE INSERT OR UPDATE OF stream_key ON public.ingest_stream_keys
  FOR EACH ROW EXECUTE FUNCTION public.ingest_stream_keys_hash_key();

ALTER TABLE public.ingest_stream_keys
  ALTER COLUMN stream_key_hash SET NOT NULL,
  ALTER COLUMN stream_key_prefix SET NOT NULL;

ALTER TABLE public.ingest_stream_keys
  DROP CONSTRAINT IF EXISTS ingest_stream_keys_stream_key_hash_key;
ALTER TABLE public.ingest_stream_keys
  ADD CONSTRAINT ingest_stream_keys_stream_key_hash_key UNIQUE (stream_key_hash);

ALTER TABLE public.ingest_stream_keys
  DROP CONSTRAINT IF EXISTS ingest_stream_keys_stream_key_hash_check;
ALTER TABLE public.ingest_stream_keys
  ADD CONSTRAINT ingest_stream_keys_stream_key_hash_check CHECK (stream_key_hash ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN public.ingest_stream_keys.stream_key_hash IS 'hex SHA-256 of the stream key; the key itself is shown once and not stored';
COMMENT ON COLUMN public.ingest_stream_keys.stream_key_prefix IS 'first 8 characters of the key, to tell keys apart in the dashboard';
COMMENT ON COLUMN public.ingest_stream_keys.stream_key IS 'deprecated plaintext key, cleared and dropped in step 2';

-- ── Output keys: encrypt ──────────────────────────────────────────────────────

ALTER TABLE public.ingest_output_keys
  ADD COLUMN IF NOT EXISTS output_key_ciphertext text,
  ADD COLUMN IF NOT EXISTS output_key_iv text,
  ADD COLUMN IF NOT EXISTS output_key_tag text;

ALTER TABLE public.ingest_output_keys ALTER COLUMN output_key DROP NOT NULL;

ALTER TABLE public.ingest_output_keys
  DROP CONSTRAINT IF EXISTS ingest_output_keys_output_key_present_check;
ALTER TABLE public.ingest_output_keys
  ADD CONSTRAINT ingest_output_keys_output_key_present_check CHECK (
    output_key IS NOT NULL
    OR (output_key_ciphertext IS NOT NULL AND output_key_iv IS NOT NULL AND output_key_tag IS NOT NULL)
  );

COMMENT ON COLUMN public.ingest_output_keys.output_key_ciphertext IS 'AES-256-GCM encrypted output key (base64, optional key-id prefix)';
COMMENT ON COLUMN public.ingest_output_keys.output_key IS 'deprecated plaintext key, cleared and dropped in step 2';
