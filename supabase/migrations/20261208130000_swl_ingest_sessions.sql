-- StreamWizard Live on the ingest tables (SWIRL-139, SWIRL-286).
--
-- 1. 'swl' is a protocol: a phone session of our own protocol, opened by the
--    Rust ingest directly at rest-api POST /api/ingest-nodes/sessions with
--    the live session's wire id.
-- 2. ingest_sessions.live_session_id: the live session a 'swl' row serves.
--    rest-api ends the calling node's open row of a live session before it
--    opens a new one, and the partial unique index keeps it to one open row
--    per live session and node, so an authorize retried after a lost answer
--    (or after an ingest restart) leaves no orphan row for
--    ingest.stream_stall to flag. Per node: a node never ends another
--    node's row, so a stale row on a dead node must not block the session
--    on the next node.
-- 3. Per stream key outage thresholds for the ingest's feed state machine
--    (architecture §6 "On the ingest"). NULL = the ingest's default; rest-api
--    leaves a NULL one out of the node's session lookup.
--
-- Constraints are added NOT VALID and validated in a second step: VALIDATE
-- scans under a SHARE UPDATE EXCLUSIVE lock instead of ACCESS EXCLUSIVE.
-- (`supabase db push` runs the file in one transaction, so the ADD's lock is
-- held to the end anyway; the split matters once the steps run apart.)
--
-- Re-runnable (SW-534): IF NOT EXISTS on columns and indexes, every
-- constraint dropped IF EXISTS before it is added again.

ALTER TABLE "public"."ingest_sessions"
    DROP CONSTRAINT IF EXISTS "ingest_sessions_protocol_check",
    ADD CONSTRAINT "ingest_sessions_protocol_check"
        CHECK ("protocol" IN ('rtmp', 'srt', 'srtla', 'swl')) NOT VALID;
ALTER TABLE "public"."ingest_sessions" VALIDATE CONSTRAINT "ingest_sessions_protocol_check";

ALTER TABLE "public"."ingest_session_stats"
    DROP CONSTRAINT IF EXISTS "ingest_session_stats_protocol_check",
    ADD CONSTRAINT "ingest_session_stats_protocol_check"
        CHECK ("protocol" IN ('rtmp', 'srt', 'srtla', 'swl')) NOT VALID;
ALTER TABLE "public"."ingest_session_stats" VALIDATE CONSTRAINT "ingest_session_stats_protocol_check";

-- A deleted live session keeps its ingest history (SET NULL).
ALTER TABLE "public"."ingest_sessions"
    ADD COLUMN IF NOT EXISTS "live_session_id" uuid,
    DROP CONSTRAINT IF EXISTS "ingest_sessions_live_session_id_fkey",
    ADD CONSTRAINT "ingest_sessions_live_session_id_fkey" FOREIGN KEY ("live_session_id")
        REFERENCES "public"."live_sessions"("id") ON DELETE SET NULL NOT VALID;
ALTER TABLE "public"."ingest_sessions" VALIDATE CONSTRAINT "ingest_sessions_live_session_id_fkey";

-- At most one open row per live session and node; also backs "end the
-- node's open row". Not CONCURRENTLY: the migration runs in a transaction,
-- and ingest_sessions is small (one row per stream), so the build is short.
CREATE UNIQUE INDEX IF NOT EXISTS "ingest_sessions_open_live_session_idx"
    ON "public"."ingest_sessions" ("live_session_id", "node_id")
    WHERE "live_session_id" IS NOT NULL AND "ended_at" IS NULL;
-- Backs the foreign key (live session deletes).
CREATE INDEX IF NOT EXISTS "ingest_sessions_live_session_id_idx"
    ON "public"."ingest_sessions" ("live_session_id")
    WHERE "live_session_id" IS NOT NULL;

-- The ingest's rules: degraded 100..10000 ms, down above degraded and at most
-- 60000, back 0..60000. A NULL column takes the ingest's default (degraded
-- 500, down 3000), which the down > degraded check uses, so a row can't hold
-- a set the ingest would refuse (it would fall back to all three defaults).
ALTER TABLE "public"."ingest_stream_keys"
    ADD COLUMN IF NOT EXISTS "outage_degraded_ms" integer,
    ADD COLUMN IF NOT EXISTS "outage_down_ms" integer,
    ADD COLUMN IF NOT EXISTS "outage_back_ms" integer,
    DROP CONSTRAINT IF EXISTS "ingest_stream_keys_outage_check",
    ADD CONSTRAINT "ingest_stream_keys_outage_check" CHECK (
        ("outage_degraded_ms" IS NULL OR "outage_degraded_ms" BETWEEN 100 AND 10000)
        AND ("outage_down_ms" IS NULL OR "outage_down_ms" <= 60000)
        AND COALESCE("outage_down_ms", 3000) > COALESCE("outage_degraded_ms", 500)
        AND ("outage_back_ms" IS NULL OR "outage_back_ms" BETWEEN 0 AND 60000)
    ) NOT VALID;
ALTER TABLE "public"."ingest_stream_keys" VALIDATE CONSTRAINT "ingest_stream_keys_outage_check";
