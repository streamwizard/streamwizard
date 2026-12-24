-- StreamWizard Live on ingest_sessions: live_session_id, the live session a
-- 'swl' row serves.
--
-- rest-api ends the calling node's open row of a live session before it opens a
-- new one, and the partial unique index keeps it to one open row per live
-- session and node, so a call that is repeated after a lost answer leaves no
-- second open row. Per node: a node never ends another node's row, so an old row
-- on a node that is gone must not block the session on the next node.

SET lock_timeout = '10s';

-- The tables are locked in the order in which a rotated or deleted key, or a
-- deleted account, takes them: the keys first, ingest_sessions (below) last. So
-- one of those and this migration can't wait for each other. The new columns of
-- ingest_stream_keys have a file of their own (20270227100310) for the same
-- reason: they lock that table for every session that opens. A DO block, because
-- the CLI sends a file as one pipeline: the locks stay until its end, but a plain
-- LOCK TABLE is refused in one.
DO $$
BEGIN
  LOCK TABLE public.ingest_stream_keys, public.live_sessions IN SHARE ROW EXCLUSIVE MODE;
END;
$$;

-- Empty in every row, so the foreign key has nothing to check. A deleted live
-- session keeps its ingest history (SET NULL).
ALTER TABLE public.ingest_sessions
  ADD COLUMN IF NOT EXISTS live_session_id uuid
    CONSTRAINT ingest_sessions_live_session_id_fkey REFERENCES public.live_sessions (id) ON DELETE SET NULL;

-- Not concurrently, on purpose. Both start empty, but building them reads the
-- whole table while it is locked: 90 days of streams, well under a second.
CREATE UNIQUE INDEX IF NOT EXISTS ingest_sessions_open_live_session_idx
  ON public.ingest_sessions (live_session_id, node_id)
  WHERE live_session_id IS NOT NULL AND ended_at IS NULL;
-- Backs the foreign key (live session deletes).
CREATE INDEX IF NOT EXISTS ingest_sessions_live_session_id_idx
  ON public.ingest_sessions (live_session_id)
  WHERE live_session_id IS NOT NULL;

RESET lock_timeout;
