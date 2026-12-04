-- The Wizard is mortal now (ws-server, modules/minecraft/wizard/notes.ts): his
-- book also keeps, exactly, how often a player killed him and how often they
-- spared his life when he begged for mercy.

ALTER TABLE public.minecraft_wizard_notes
  ADD COLUMN slew integer NOT NULL DEFAULT 0,
  ADD COLUMN spared integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT minecraft_wizard_notes_life_tally_check CHECK (slew >= 0 AND spared >= 0);
