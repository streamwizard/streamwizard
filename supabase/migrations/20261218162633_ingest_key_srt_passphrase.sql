-- SWIRL-502: an optional SRT passphrase per stream key (security finding L2).
--
-- Without one, SRT/SRTLA carry the stream key and the video in the clear: the
-- key alone is enough to stream as the user. With one, libsrt encrypts the
-- stream and a sender without the passphrase can't connect.
--
-- Stored readable, like stream_key: the ingest hands it to libsrt. The
-- table is service-role only for writes (20261028130900); users keep SELECT
-- on their own rows.
--
-- 10 to 79 characters (libsrt's limits), printable ASCII without spaces.

ALTER TABLE "public"."ingest_stream_keys"
    ADD COLUMN IF NOT EXISTS "srt_passphrase" text NULL;

ALTER TABLE "public"."ingest_stream_keys"
    ADD CONSTRAINT "ingest_stream_keys_srt_passphrase_check" CHECK (
        "srt_passphrase" IS NULL
        OR (char_length("srt_passphrase") BETWEEN 10 AND 79 AND "srt_passphrase" ~ '^[\x21-\x7E]+$')
    );
