-- StreamWizard Live on the ingest tables (SWIRL-139, SWIRL-286).
--
-- 1. 'swl' is a protocol: a phone session of our own protocol, opened by the
--    Rust ingest through ingest-control with the live session's wire id.
-- 2. ingest_sessions.live_session_id: the live session a 'swl' row serves.
--    rest-api ends the open row of a live session before it opens a new one,
--    and the partial unique index keeps it to one open row, so an authorize
--    retried after a lost answer (or after an ingest restart) leaves no
--    orphan row for ingest.stream_stall to flag.
-- 3. Per stream key outage thresholds for the ingest's feed state machine
--    (architecture §6 "On the ingest"). NULL = the ingest's default; rest-api
--    leaves a NULL one out of the node's session lookup.

ALTER TABLE "public"."ingest_sessions"
    DROP CONSTRAINT "ingest_sessions_protocol_check",
    ADD CONSTRAINT "ingest_sessions_protocol_check"
        CHECK ("protocol" IN ('rtmp', 'srt', 'srtla', 'swl'));

ALTER TABLE "public"."ingest_session_stats"
    DROP CONSTRAINT "ingest_session_stats_protocol_check",
    ADD CONSTRAINT "ingest_session_stats_protocol_check"
        CHECK ("protocol" IN ('rtmp', 'srt', 'srtla', 'swl'));

-- A deleted live session keeps its ingest history (SET NULL).
ALTER TABLE "public"."ingest_sessions"
    ADD COLUMN "live_session_id" uuid
        REFERENCES "public"."live_sessions"("id") ON DELETE SET NULL;

-- At most one open row per live session; also backs "end the open row".
CREATE UNIQUE INDEX "ingest_sessions_open_live_session_idx"
    ON "public"."ingest_sessions" ("live_session_id")
    WHERE "live_session_id" IS NOT NULL AND "ended_at" IS NULL;
-- Backs the foreign key (live session deletes).
CREATE INDEX "ingest_sessions_live_session_id_idx"
    ON "public"."ingest_sessions" ("live_session_id")
    WHERE "live_session_id" IS NOT NULL;

-- The ingest's rules: degraded 100..10000 ms, down above degraded and at most
-- 60000, back 0..60000. A NULL column takes the ingest's default (degraded
-- 500, down 3000), which the down > degraded check uses, so a row can't hold
-- a set the ingest would refuse (it would fall back to all three defaults).
ALTER TABLE "public"."ingest_stream_keys"
    ADD COLUMN "outage_degraded_ms" integer,
    ADD COLUMN "outage_down_ms" integer,
    ADD COLUMN "outage_back_ms" integer,
    ADD CONSTRAINT "ingest_stream_keys_outage_check" CHECK (
        ("outage_degraded_ms" IS NULL OR "outage_degraded_ms" BETWEEN 100 AND 10000)
        AND ("outage_down_ms" IS NULL OR "outage_down_ms" <= 60000)
        AND COALESCE("outage_down_ms", 3000) > COALESCE("outage_degraded_ms", 500)
        AND ("outage_back_ms" IS NULL OR "outage_back_ms" BETWEEN 0 AND 60000)
    );
