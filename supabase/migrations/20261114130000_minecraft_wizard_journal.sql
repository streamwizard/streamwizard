-- The Wizard's journal (ws-server, modules/minecraft/wizard/notes.ts).
--
-- Until now his notes on a player were one short text the brain rewrote after
-- every visit, so older details were squeezed out. Now every visit adds an
-- entry and entries are never rewritten: the journal only grows. His prompt
-- shows the newest entries that fit; the rest stays here.
--
-- minecraft_wizard_journal
--   one row per player per visit: what he wrote down about them afterwards.
--
-- minecraft_wizard_notes keeps the per-player row (meetings, last seen, the
-- name they asked for, the exact tally). Its `notes` column is no longer
-- written; what it held moves into the journal as each player's first entry.
--
-- Only ws-server reads and writes it, with the service role, so there are no
-- policies.

CREATE TABLE public.minecraft_wizard_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  server_id text NOT NULL,
  player_uuid uuid NOT NULL,
  entry text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_wizard_journal_player_fkey FOREIGN KEY (server_id, player_uuid)
    REFERENCES public.minecraft_wizard_notes (server_id, player_uuid) ON DELETE CASCADE,
  CONSTRAINT minecraft_wizard_journal_entry_check CHECK (char_length(entry) BETWEEN 1 AND 1000)
);

CREATE INDEX minecraft_wizard_journal_player_idx
  ON public.minecraft_wizard_journal (server_id, player_uuid, created_at DESC);

ALTER TABLE public.minecraft_wizard_journal ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.minecraft_wizard_journal FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_wizard_journal TO service_role;

INSERT INTO public.minecraft_wizard_journal (server_id, player_uuid, entry, created_at)
SELECT server_id, player_uuid, left(notes, 1000), coalesce(last_seen_at, updated_at)
FROM public.minecraft_wizard_notes
WHERE notes <> '';

UPDATE public.minecraft_wizard_notes SET notes = '' WHERE notes <> '';
