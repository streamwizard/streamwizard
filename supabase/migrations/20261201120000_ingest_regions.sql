-- Ingest regions for StreamWizard Live: the phone lists them
-- (GET /api/live/regions) and picks one when it opens a session. A region
-- is a slug ops sets up; an ingest node joins one with region_id.
--
-- A "live node" (one rest-api hands to phones) is: status 'linked', not in
-- maintenance (deliberately down), a host
-- (COALESCE(public_hostname, public_ip)), a live_port, and a region that is
-- active. A region with no live node is not listed.
--
-- Service-role only: RLS on, no policies, nothing granted to anon or
-- authenticated. rest-api reads it with the service role.
CREATE TABLE IF NOT EXISTS "public"."ingest_regions" (
    "id" text NOT NULL,
    "label" text NOT NULL,
    "sort" integer NOT NULL DEFAULT 0,
    "active" boolean NOT NULL DEFAULT true,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "ingest_regions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ingest_regions_id_check" CHECK ("id" ~ '^[a-z0-9-]{1,32}$'),
    CONSTRAINT "ingest_regions_label_check" CHECK (char_length("label") BETWEEN 1 AND 64)
);

ALTER TABLE "public"."ingest_regions" OWNER TO "postgres";

CREATE OR REPLACE TRIGGER "ingest_regions_updated_at"
    BEFORE UPDATE ON "public"."ingest_regions"
    FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

ALTER TABLE "public"."ingest_regions" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."ingest_regions" FROM anon, authenticated;
GRANT ALL ON TABLE "public"."ingest_regions" TO "service_role";

ALTER TABLE "public"."ingest_nodes"
    ADD COLUMN IF NOT EXISTS "region_id" text
        CONSTRAINT "ingest_nodes_region_id_fkey" REFERENCES "public"."ingest_regions"("id") ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "live_port" integer
        CONSTRAINT "ingest_nodes_live_port_check" CHECK ("live_port" BETWEEN 1 AND 65535);

CREATE INDEX IF NOT EXISTS "ingest_nodes_region_id_idx" ON "public"."ingest_nodes" ("region_id");

COMMENT ON COLUMN "public"."ingest_nodes"."region_id" IS
    'Ingest region (ingest_regions.id) this node serves for StreamWizard Live. null: not offered to phones.';
COMMENT ON COLUMN "public"."ingest_nodes"."live_port" IS
    'UDP port of the StreamWizard Live bonded protocol on this node. null: the node does not run it.';
