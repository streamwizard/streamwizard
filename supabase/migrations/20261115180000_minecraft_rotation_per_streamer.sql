-- Minecraft reward rotation per streamer.
--
-- Until now one pack was live on every linked channel at once. Now each
-- streamer gets their own pack, picked at random, so the streamers playing
-- together show different rewards: no two of them have the same pack at the
-- same time (while there are enough packs) and nobody gets the pack they just
-- had. Each pack runs its own duration from when it went live on that channel.
--
-- minecraft_rotations keeps whether the server's rotation runs; its pack_id
-- and started_at are no longer used.
--
-- minecraft_rotation_assignments
--   the pack live on one streamer's channel, and since when. A stopped
--   rotation keeps its rows: what's live stays live.
--
-- Only ws-server reads and writes it, with the service role, so there are no
-- policies.

CREATE TABLE public.minecraft_rotation_assignments (
  server_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pack_id uuid REFERENCES public.minecraft_reward_packs(id) ON DELETE SET NULL,
  -- When pack_id went live on this channel.
  started_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_rotation_assignments_pkey PRIMARY KEY (server_id, user_id),
  CONSTRAINT minecraft_rotation_assignments_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$')
);

CREATE INDEX minecraft_rotation_assignments_pack_id_idx ON public.minecraft_rotation_assignments (pack_id);
CREATE INDEX minecraft_rotation_assignments_user_id_idx ON public.minecraft_rotation_assignments (user_id);

ALTER TABLE public.minecraft_rotation_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.minecraft_rotation_assignments FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_rotation_assignments TO service_role;
