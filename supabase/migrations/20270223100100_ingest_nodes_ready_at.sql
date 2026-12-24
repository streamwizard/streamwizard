-- When a node's ingest first said that it runs (SW-829). A claimed node is
-- 'linked' while its install script still works; streams go to it only from
-- ready_at on (getActiveIngestNodeHosts). rest-api sets it at the node's first
-- POST /api/ingest-nodes/me/ws-token, which the ingest sends once its listeners
-- are up.
--
-- Nullable without a default: a claim by an older rest-api leaves it null, and
-- the node's next token request fills it.
ALTER TABLE public.ingest_nodes ADD COLUMN IF NOT EXISTS ready_at timestamptz;

COMMENT ON COLUMN public.ingest_nodes.ready_at IS 'when the node''s ingest first ran; null: not yet, and it gets no streams';

-- The nodes that are linked today get streams already.
UPDATE public.ingest_nodes SET ready_at = now() WHERE status = 'linked' AND ready_at IS NULL;
