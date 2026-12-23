-- Which stream key an ingest session was opened with. Rotating a key keeps its
-- row (and id) and replaces the secret, so key_id alone can't tell whether a
-- running session still uses the current key. rest-api stores the key's
-- stream_key_prefix here when it opens a session, and compares it with the
-- key's current one each time the ingest node checks the session again.
--
-- The prefix, not the hash: owners can read their own sessions, and the prefix
-- is the part of a key the dashboard already shows them.
--
-- Nullable: sessions opened before this column have none, and count as opened
-- with the current key.
ALTER TABLE public.ingest_sessions
  ADD COLUMN IF NOT EXISTS stream_key_prefix text;

COMMENT ON COLUMN public.ingest_sessions.stream_key_prefix IS 'stream_key_prefix of the ingest key when the session was opened; null for sessions older than the column';
