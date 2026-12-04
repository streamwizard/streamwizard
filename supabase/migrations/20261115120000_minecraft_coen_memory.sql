-- AI Coen's memory (ws-server, modules/minecraft/coen/memory.ts).
--
-- Coen is one character living in several villages of a Minecraft server, so
-- every Coen mob shares this memory.
--
-- minecraft_coen_players
--   one row per Minecraft server and player: how often he talked with them,
--   how often they killed him, whether they claimed to be the real Coen, and
--   when he last saw them. Counted by code.
--
-- minecraft_coen_journal
--   one row per player per talk: the note his brain wrote afterwards, and the
--   village it happened in. Only ever added to. Notes about players who are
--   not around are what he passes on as gossip.
--
-- Only ws-server reads and writes them, with the service role, so there are
-- no policies.

CREATE TABLE public.minecraft_coen_players (
  server_id text NOT NULL,
  player_uuid uuid NOT NULL,
  player_name text NOT NULL,
  meetings integer NOT NULL DEFAULT 0,
  kills integer NOT NULL DEFAULT 0,
  claims_coen boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_coen_players_pkey PRIMARY KEY (server_id, player_uuid),
  CONSTRAINT minecraft_coen_players_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$'),
  CONSTRAINT minecraft_coen_players_player_name_check CHECK (player_name ~ '^[A-Za-z0-9_]{1,16}$'),
  CONSTRAINT minecraft_coen_players_counts_check CHECK (meetings >= 0 AND kills >= 0)
);

ALTER TABLE public.minecraft_coen_players ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.minecraft_coen_players FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_coen_players TO service_role;

CREATE TABLE public.minecraft_coen_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  server_id text NOT NULL,
  player_uuid uuid NOT NULL,
  player_name text NOT NULL,
  village text,
  entry text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_coen_journal_player_fkey FOREIGN KEY (server_id, player_uuid)
    REFERENCES public.minecraft_coen_players (server_id, player_uuid) ON DELETE CASCADE,
  CONSTRAINT minecraft_coen_journal_entry_check CHECK (char_length(entry) BETWEEN 1 AND 1000),
  CONSTRAINT minecraft_coen_journal_village_check CHECK (village IS NULL OR char_length(village) <= 64)
);

CREATE INDEX minecraft_coen_journal_player_idx
  ON public.minecraft_coen_journal (server_id, player_uuid, created_at DESC);
CREATE INDEX minecraft_coen_journal_recent_idx
  ON public.minecraft_coen_journal (server_id, created_at DESC);

ALTER TABLE public.minecraft_coen_journal ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.minecraft_coen_journal FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_coen_journal TO service_role;
