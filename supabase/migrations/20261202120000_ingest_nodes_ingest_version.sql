-- The Rust ingest's build version (its image tag, e.g. sha-abc1234), which the
-- node reports itself through PATCH /api/ingest-nodes/me whenever it changes
-- (streamwizard-live SWIRL-150), so version drift between nodes shows in the
-- admin panel. NULL: never reported (a node still on ingest-media).
ALTER TABLE "public"."ingest_nodes" ADD COLUMN "ingest_version" text;
