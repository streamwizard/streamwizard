-- Key tables: a signed-in session reads the columns that describe a key, and
-- the service role reads the key itself.
--
-- Owners keep SELECT on their own ingest keys and output keys, and admins on
-- the node key tables (the row policies are unchanged), for a key's id, label,
-- state and timestamps, and the stream key prefix the dashboard shows. The
-- key columns (plaintext, hash, ciphertext, iv, tag) are granted to the
-- service role only, which is how every query in packages/supabase reads
-- them. The same shape as obs_instances and the integration tables in
-- 20261222161000_role_grants.sql.
--
-- A column added to one of these tables later is not readable by a session
-- until a migration grants it.

-- The same columns as INGEST_STREAM_KEY_COLUMNS in queries/ingest/ingest.ts.
REVOKE ALL ON TABLE public.ingest_stream_keys FROM anon, authenticated;
GRANT SELECT (
  id, user_id, label, is_active, created_at, last_used_at, stream_key_prefix
) ON TABLE public.ingest_stream_keys TO authenticated;

REVOKE ALL ON TABLE public.ingest_output_keys FROM anon, authenticated;
GRANT SELECT (
  id, user_id, key_id, label, is_active, created_at, last_used_at
) ON TABLE public.ingest_output_keys TO authenticated;

REVOKE ALL ON TABLE public.obs_node_api_keys FROM anon, authenticated;
GRANT SELECT (id, node_id, type, created_at) ON TABLE public.obs_node_api_keys TO authenticated;

REVOKE ALL ON TABLE public.ingest_node_api_keys FROM anon, authenticated;
GRANT SELECT (id, node_id, created_at) ON TABLE public.ingest_node_api_keys TO authenticated;
