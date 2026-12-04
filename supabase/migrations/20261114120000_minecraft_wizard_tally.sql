-- The Wizard's exact tally per player (ws-server, modules/minecraft/wizard/notes.ts).
--
-- His notes are prose the brain rewrites after every visit, and prose loses
-- details: a nickname a player asked for, how often they hit him. These
-- columns are kept by code instead, never by the brain:
--   call_name  the name the player asked him to call them (null: none)
--   hits       times the player hit him, over all visits (counted by the mod)
--   attacks    times he attacked the player
--   food       pieces of food he gave the player

ALTER TABLE public.minecraft_wizard_notes
  ADD COLUMN call_name text,
  ADD COLUMN hits integer NOT NULL DEFAULT 0,
  ADD COLUMN attacks integer NOT NULL DEFAULT 0,
  ADD COLUMN food integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT minecraft_wizard_notes_call_name_check CHECK (call_name IS NULL OR char_length(call_name) BETWEEN 1 AND 24),
  ADD CONSTRAINT minecraft_wizard_notes_tally_check CHECK (hits >= 0 AND attacks >= 0 AND food >= 0);
