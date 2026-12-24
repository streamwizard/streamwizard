-- StreamWizard Live: the diagnostics a user sends us from the phone app.
--
-- The phone sends a bundle only when the user taps Send. rest-api
-- (POST /api/live/diagnostics, contract in
-- docs/live/dev/diagnostics-upload-contract.md) checks it, stores the gzip files
-- in the private bucket live-diagnostics at <user_id>/<ref>/<file name>, and
-- adds one row here. Staff find a bundle in web-admin by its reference id.
--
-- A bundle is personal data. Only staff read it (is_strong_admin()), and
-- rest-api's hourly clean-up deletes the row and its files after 30 days.
-- Deleting the account's data takes the rows with it (ON DELETE CASCADE); the
-- account deletion removes the files, and the clean-up whatever is left of them.

SET lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.live_diagnostics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SWD-XXXX-XXXX in Crockford base32, which the user quotes to support.
  ref text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  app_version text NOT NULL,
  device text NOT NULL,
  android text NOT NULL,
  -- What the user wrote with it. null: nothing.
  note text,
  includes_location boolean NOT NULL DEFAULT false,
  -- [{name, kind, size_bytes, from_ms, to_ms}], one entry per file.
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The gzip bytes of all files together.
  size_bytes bigint NOT NULL DEFAULT 0,
  CONSTRAINT live_diagnostics_ref_key UNIQUE (ref),
  CONSTRAINT live_diagnostics_ref_check CHECK (ref ~ '^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
  CONSTRAINT live_diagnostics_app_version_check CHECK (char_length(app_version) <= 60),
  CONSTRAINT live_diagnostics_device_check CHECK (char_length(device) <= 80),
  CONSTRAINT live_diagnostics_android_check CHECK (char_length(android) <= 40),
  CONSTRAINT live_diagnostics_note_check CHECK (char_length(note) <= 500),
  CONSTRAINT live_diagnostics_files_check CHECK (jsonb_typeof(files) = 'array' AND jsonb_array_length(files) <= 20),
  CONSTRAINT live_diagnostics_files_size_check CHECK (octet_length(files::text) <= 8192),
  CONSTRAINT live_diagnostics_size_bytes_check CHECK (size_bytes >= 0)
);

COMMENT ON TABLE public.live_diagnostics IS
  'Diagnostics bundles from the StreamWizard Live phone app, for 30 days. Staff read; only the service role writes.';

-- Backs the staff list (newest first).
CREATE INDEX IF NOT EXISTS live_diagnostics_created_at_idx ON public.live_diagnostics (created_at DESC);
-- Backs the user foreign key (account deletes) and one user's bundles.
CREATE INDEX IF NOT EXISTS live_diagnostics_user_id_idx ON public.live_diagnostics (user_id, created_at DESC);
-- Backs the clean-up.
CREATE INDEX IF NOT EXISTS live_diagnostics_expires_at_idx ON public.live_diagnostics (expires_at);

-- Staff read, nobody else: no policy for the owner, and no writes but the
-- service role's.
ALTER TABLE public.live_diagnostics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_diagnostics FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_diagnostics TO service_role;
GRANT SELECT ON public.live_diagnostics TO authenticated;

DROP POLICY IF EXISTS live_diagnostics_admin_select ON public.live_diagnostics;
CREATE POLICY live_diagnostics_admin_select ON public.live_diagnostics
  FOR SELECT TO authenticated
  USING ((SELECT public.is_strong_admin()));

-- The bucket is private: no public addresses. 25 MiB per file is the most
-- rest-api takes for a whole bundle.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('live-diagnostics', 'live-diagnostics', false, 26214400)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit;

-- The same rule for the files. storage.objects belongs to Supabase and has row
-- level security on; this migration only adds a policy to it.
DROP POLICY IF EXISTS live_diagnostics_admin_select ON storage.objects;
CREATE POLICY live_diagnostics_admin_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'live-diagnostics' AND (SELECT public.is_strong_admin()));

RESET lock_timeout;
