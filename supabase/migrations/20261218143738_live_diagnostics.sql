-- Diagnostics bundles from the StreamWizard Live phone app (SWIRL-497,
-- contract: streamwizard-live docs/dev/diagnostics-upload-contract.md).
--
-- The phone sends a bundle only when the user taps Send. rest-api
-- (POST /api/live/diagnostics) checks it, stores the gzip files in the private
-- bucket live-diagnostics at <user_id>/<ref>/<file name> and inserts one row
-- here with the service role. Staff find a bundle by its reference id in
-- web-admin (Live diagnostics), which reads with the service role too.
--
--   ref          SWD-XXXX-XXXX, Crockford base32 from a CSPRNG; the user
--                quotes it to support
--   files        [{name, kind, size_bytes, from_ms, to_ms}], at most 20
--   size_bytes   the gzip bytes of all files together
--   expires_at   created + 30 days; rest-api's hourly retention job deletes
--                the row and its objects after that
--
-- RLS: staff (is_strong_admin(), the same rule as every other admin policy;
-- users.role is gone since 20261208160000) may select. No user policies:
-- inserts and deletes only by the service role. Deleting the user cascades
-- the rows; rest-api removes the objects (account deletion and the
-- retention job's orphan sweep).

CREATE TABLE IF NOT EXISTS "public"."live_diagnostics" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "ref" text NOT NULL,
    "user_id" uuid NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "expires_at" timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
    "app_version" text NOT NULL,
    "device" text NOT NULL,
    "android" text NOT NULL,
    "note" text,
    "includes_location" boolean NOT NULL DEFAULT false,
    "files" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "size_bytes" bigint NOT NULL DEFAULT 0,
    CONSTRAINT "live_diagnostics_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "live_diagnostics_ref_key" UNIQUE ("ref"),
    CONSTRAINT "live_diagnostics_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "public"."users"("id") ON DELETE CASCADE,
    CONSTRAINT "live_diagnostics_ref_check" CHECK ("ref" ~ '^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
    CONSTRAINT "live_diagnostics_app_version_check" CHECK (char_length("app_version") <= 60),
    CONSTRAINT "live_diagnostics_device_check" CHECK (char_length("device") <= 80),
    CONSTRAINT "live_diagnostics_android_check" CHECK (char_length("android") <= 40),
    CONSTRAINT "live_diagnostics_note_check" CHECK ("note" IS NULL OR char_length("note") <= 500),
    CONSTRAINT "live_diagnostics_files_check"
        CHECK (jsonb_typeof("files") = 'array' AND jsonb_array_length("files") <= 20),
    CONSTRAINT "live_diagnostics_size_bytes_check" CHECK ("size_bytes" >= 0)
);

-- The staff list (newest first), the user's bundles (account deletion, the
-- cascade) and the retention job's expired scan.
CREATE INDEX IF NOT EXISTS "live_diagnostics_created_at_idx" ON "public"."live_diagnostics" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "live_diagnostics_user_id_idx" ON "public"."live_diagnostics" ("user_id");
CREATE INDEX IF NOT EXISTS "live_diagnostics_expires_at_idx" ON "public"."live_diagnostics" ("expires_at");

ALTER TABLE "public"."live_diagnostics" OWNER TO "postgres";
ALTER TABLE "public"."live_diagnostics" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."live_diagnostics" FROM anon, authenticated;
GRANT ALL ON TABLE "public"."live_diagnostics" TO "service_role";
GRANT SELECT ON TABLE "public"."live_diagnostics" TO "authenticated";

DROP POLICY IF EXISTS "Staff read live diagnostics" ON "public"."live_diagnostics";
CREATE POLICY "Staff read live diagnostics" ON "public"."live_diagnostics"
    AS PERMISSIVE FOR SELECT TO authenticated
    USING ( ( SELECT public.is_strong_admin() ) );

-- Private bucket: no public URLs, 25 MiB per object (the request cap).
INSERT INTO storage.buckets ("id", "name", "public", "file_size_limit")
VALUES ('live-diagnostics', 'live-diagnostics', false, 26214400)
ON CONFLICT ("id") DO UPDATE SET "public" = false, "file_size_limit" = EXCLUDED."file_size_limit";

-- Staff read only. Writes and deletes come from the service role, which
-- skips RLS.
DROP POLICY IF EXISTS "Staff read live diagnostics objects" ON storage.objects;
CREATE POLICY "Staff read live diagnostics objects" ON storage.objects
    AS PERMISSIVE FOR SELECT TO authenticated
    USING ( "bucket_id" = 'live-diagnostics' AND ( SELECT public.is_strong_admin() ) );
