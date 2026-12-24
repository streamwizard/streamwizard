-- StreamWizard Live: the diagnostics a user sends us from the phone app.
--
-- The phone sends a bundle only when the user taps Send. rest-api
-- (POST /api/live/diagnostics, contract in
-- docs/live/dev/diagnostics-upload-contract.md) checks it, stores the gzip files
-- in the private bucket live-diagnostics at <user_id>/<ref>/<file name>, and
-- adds one row here. Staff find a bundle in web-admin by its reference id.
--
-- A bundle is personal data. Only the service role reads it: web-admin checks for
-- staff itself and keeps in its admin log who opened what. rest-api's hourly
-- clean-up deletes the row and its files after 30 days. Deleting the account's
-- data takes the rows with it (ON DELETE CASCADE); the account deletion removes
-- the files, and the clean-up whatever is left of them.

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
  'Diagnostics bundles from the StreamWizard Live phone app, for 30 days. Only the service role reads and writes.';

-- Backs the staff list (newest first).
CREATE INDEX IF NOT EXISTS live_diagnostics_created_at_idx ON public.live_diagnostics (created_at DESC);
-- Backs the user foreign key (account deletes) and one user's bundles.
CREATE INDEX IF NOT EXISTS live_diagnostics_user_id_idx ON public.live_diagnostics (user_id, created_at DESC);
-- Backs the clean-up.
CREATE INDEX IF NOT EXISTS live_diagnostics_expires_at_idx ON public.live_diagnostics (expires_at);

-- No policy and no grant for anyone who signs in, staff and the owner included.
ALTER TABLE public.live_diagnostics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_diagnostics FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_diagnostics TO service_role;

-- The bucket is private: no public addresses, and no policy on storage.objects
-- names it, so only the service role reaches the files. 25 MiB per file is the
-- most rest-api takes for a whole bundle.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('live-diagnostics', 'live-diagnostics', false, 26214400, ARRAY['application/gzip'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

RESET lock_timeout;
