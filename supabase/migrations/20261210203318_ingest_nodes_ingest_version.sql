-- The Rust ingest's build version (its image tag, e.g. sha-abc1234), which the
-- node reports itself through PATCH /api/ingest-nodes/me whenever it changes
-- (streamwizard-live SWIRL-150; SWIRL-425 brings it back after SWIRL-421), so version drift between nodes shows in the
-- admin panel. NULL: never reported (a node that never ran the Rust ingest).
-- ingest-media reports nothing, so a node switched back to it keeps its last
-- Rust version here.
ALTER TABLE "public"."ingest_nodes" ADD COLUMN "ingest_version" text;
