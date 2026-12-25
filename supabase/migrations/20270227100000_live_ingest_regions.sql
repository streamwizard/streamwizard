-- Regions for StreamWizard Live, our own streaming protocol. The phone lists
-- them and picks one when it opens a session. A region is a short name ops sets
-- up; an ingest node joins one with region_id.
--
-- A node goes to phones when it is linked and its ingest runs (ready_at), has a
-- host (public_hostname, else public_ip) and a live_port, and its region is
-- active. The query is packages/supabase/src/queries/ingest/regions.ts. A
-- region without such a node is not listed.

CREATE TABLE IF NOT EXISTS public.ingest_regions (
  id text PRIMARY KEY,
  label text NOT NULL,
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingest_regions_id_check CHECK (id ~ '^[a-z0-9-]{1,32}$'),
  CONSTRAINT ingest_regions_label_check CHECK (char_length(label) BETWEEN 1 AND 64)
);

COMMENT ON TABLE public.ingest_regions IS
  'Where a phone can stream to with StreamWizard Live. Filled in by ops. Service role only.';

CREATE OR REPLACE TRIGGER ingest_regions_updated_at
  BEFORE UPDATE ON public.ingest_regions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Service role only: RLS on, no policies, no grants to anon or authenticated.
ALTER TABLE public.ingest_regions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ingest_regions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ingest_regions TO service_role;

SET lock_timeout = '10s';

ALTER TABLE public.ingest_nodes
  ADD COLUMN IF NOT EXISTS region_id text
    CONSTRAINT ingest_nodes_region_id_fkey REFERENCES public.ingest_regions (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS live_port integer
    CONSTRAINT ingest_nodes_live_port_check CHECK (live_port BETWEEN 1 AND 65535),
  ADD COLUMN IF NOT EXISTS plugin_host text,
  ADD COLUMN IF NOT EXISTS plugin_port integer
    CONSTRAINT ingest_nodes_plugin_port_check CHECK (plugin_port BETWEEN 1 AND 65535),
  ADD COLUMN IF NOT EXISTS ingest_version text;

-- Backs the foreign key. Not concurrently: the table has one row per server.
CREATE INDEX IF NOT EXISTS ingest_nodes_region_id_idx ON public.ingest_nodes (region_id)
  WHERE region_id IS NOT NULL;

COMMENT ON COLUMN public.ingest_nodes.region_id IS
  'The region this node serves for StreamWizard Live. null: not offered to phones.';
COMMENT ON COLUMN public.ingest_nodes.live_port IS
  'UDP port of the StreamWizard Live protocol on this node. null: the node does not run it.';
COMMENT ON COLUMN public.ingest_nodes.plugin_host IS
  'Host the OBS plugin connects to on this node. null (or plugin_port null): plugins are not sent here.';
COMMENT ON COLUMN public.ingest_nodes.plugin_port IS
  'Port of the OBS plugin listener on this node. null (or plugin_host null): plugins are not sent here.';
COMMENT ON COLUMN public.ingest_nodes.ingest_version IS
  'Build of the ingest (its image tag), as the node reported it last. null: never reported.';

RESET lock_timeout;
