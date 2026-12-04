-- The Wizard's memory of the players he met (ws-server,
-- modules/minecraft/wizard/notes.ts).
--
-- minecraft_wizard_notes
--   one row per Minecraft server and player: a short note the Wizard's brain
--   rewrites after every visit (what the player wanted, how they treated him,
--   what he gave them, how he left feeling), how often he dealt with them,
--   and when last. The note goes back into his prompt the next time he meets
--   that player.
--
-- Only ws-server reads and writes it, with the service role, so there are no
-- policies.

CREATE TABLE public.minecraft_wizard_notes (
  server_id text NOT NULL,
  player_uuid uuid NOT NULL,
  player_name text,
  notes text NOT NULL DEFAULT '',
  meetings integer NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_wizard_notes_pkey PRIMARY KEY (server_id, player_uuid),
  CONSTRAINT minecraft_wizard_notes_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$'),
  CONSTRAINT minecraft_wizard_notes_player_name_check CHECK (player_name IS NULL OR player_name ~ '^[A-Za-z0-9_]{1,16}$'),
  CONSTRAINT minecraft_wizard_notes_notes_check CHECK (char_length(notes) <= 2000),
  CONSTRAINT minecraft_wizard_notes_meetings_check CHECK (meetings >= 0)
);

ALTER TABLE public.minecraft_wizard_notes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.minecraft_wizard_notes FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_wizard_notes TO service_role;

CREATE OR REPLACE TRIGGER minecraft_wizard_notes_updated_at
  BEFORE UPDATE ON public.minecraft_wizard_notes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
