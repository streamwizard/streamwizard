-- Minecraft channel-point redeems.
--
-- A Minecraft server (server ids are the keys of ws-server's
-- MINECRAFT_SERVER_KEYS) has one set of channel-point rewards that every
-- streamer playing on it gets: a viewer on any of their channels can redeem
-- them, and the action runs on that streamer's player. Rewards rotate in
-- packs, once per server, so all channels show the same rewards at the same
-- time.
--
-- minecraft_players
--   links a StreamWizard account to its player on one server, with that
--   streamer's chat settings.
-- minecraft_channel_point_rewards
--   the server's rewards. The Twitch columns use the names of Helix "Create
--   Custom Rewards"; action and metadata_template (an action.trigger metadata
--   object whose strings may hold {user_id}, {user_login}, {user_name} and
--   {user_input}) say what a redeem does. in_rotation is whether viewers can
--   redeem it right now (each copy's is_enabled on Twitch).
-- minecraft_channel_point_reward_instances
--   a reward's copy on one streamer's channel: Twitch needs a custom reward
--   per channel, and only the client id that made it can change it.
-- minecraft_reward_packs, minecraft_reward_pack_items
--   named sets of rewards, each live for duration_minutes; the rotation runs
--   them in `position` order and starts over. Rewards in no pack are left to
--   the streamers.
-- minecraft_rotations
--   the rotation's state per server, so a ws-server restart resumes it.
--
-- Only ws-server reads and writes these, with the service role, so there are
-- no policies.

CREATE TABLE public.minecraft_players (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  server_id text NOT NULL,
  player_uuid uuid NOT NULL,
  player_name text,
  -- The StreamWizard bot says each refunded redeem, with the reason.
  announce_refunds boolean NOT NULL DEFAULT false,
  -- A chat announcement says when the rotation puts a new pack live.
  announce_packs boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_players_pkey PRIMARY KEY (id),
  CONSTRAINT minecraft_players_user_server_key UNIQUE (user_id, server_id),
  CONSTRAINT minecraft_players_server_player_key UNIQUE (server_id, player_uuid),
  CONSTRAINT minecraft_players_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$'),
  CONSTRAINT minecraft_players_player_name_check CHECK (player_name IS NULL OR player_name ~ '^[A-Za-z0-9_]{1,16}$')
);

CREATE TABLE public.minecraft_channel_point_rewards (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  server_id text NOT NULL,
  in_rotation boolean NOT NULL DEFAULT false,
  title text NOT NULL,
  cost integer NOT NULL,
  prompt text NOT NULL DEFAULT '',
  background_color text NOT NULL,
  is_user_input_required boolean NOT NULL DEFAULT false,
  is_max_per_stream_enabled boolean NOT NULL DEFAULT false,
  max_per_stream integer NOT NULL DEFAULT 1,
  is_max_per_user_per_stream_enabled boolean NOT NULL DEFAULT false,
  max_per_user_per_stream integer NOT NULL DEFAULT 1,
  is_global_cooldown_enabled boolean NOT NULL DEFAULT false,
  global_cooldown_seconds integer NOT NULL DEFAULT 60,
  should_redemptions_skip_request_queue boolean NOT NULL DEFAULT false,
  action text NOT NULL,
  metadata_template jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_channel_point_rewards_pkey PRIMARY KEY (id),
  CONSTRAINT minecraft_channel_point_rewards_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$'),
  -- Twitch's own limits, so a row can always be sent as it is.
  CONSTRAINT minecraft_channel_point_rewards_title_check CHECK (char_length(btrim(title)) BETWEEN 1 AND 45),
  CONSTRAINT minecraft_channel_point_rewards_cost_check CHECK (cost >= 1),
  CONSTRAINT minecraft_channel_point_rewards_prompt_check CHECK (char_length(prompt) <= 200),
  CONSTRAINT minecraft_channel_point_rewards_background_color_check CHECK (background_color ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT minecraft_channel_point_rewards_max_per_stream_check CHECK (max_per_stream >= 1),
  CONSTRAINT minecraft_channel_point_rewards_max_per_user_per_stream_check CHECK (max_per_user_per_stream >= 1),
  CONSTRAINT minecraft_channel_point_rewards_global_cooldown_seconds_check CHECK (global_cooldown_seconds BETWEEN 1 AND 604800),
  CONSTRAINT minecraft_channel_point_rewards_action_check CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  CONSTRAINT minecraft_channel_point_rewards_metadata_template_check CHECK (jsonb_typeof(metadata_template) = 'object')
);

-- Twitch wants titles unique per channel, case-insensitively, and every
-- channel on the server gets them all.
CREATE UNIQUE INDEX minecraft_channel_point_rewards_server_title_key
  ON public.minecraft_channel_point_rewards (server_id, lower(btrim(title)));

CREATE TABLE public.minecraft_channel_point_reward_instances (
  reward_id uuid NOT NULL REFERENCES public.minecraft_channel_point_rewards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  twitch_reward_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_channel_point_reward_instances_pkey PRIMARY KEY (reward_id, user_id),
  CONSTRAINT minecraft_channel_point_reward_instances_twitch_reward_id_key UNIQUE (twitch_reward_id)
);

CREATE INDEX minecraft_channel_point_reward_instances_user_id_idx
  ON public.minecraft_channel_point_reward_instances (user_id);

CREATE TABLE public.minecraft_reward_packs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  server_id text NOT NULL,
  name text NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 30,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_reward_packs_pkey PRIMARY KEY (id),
  CONSTRAINT minecraft_reward_packs_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$'),
  CONSTRAINT minecraft_reward_packs_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  CONSTRAINT minecraft_reward_packs_duration_minutes_check CHECK (duration_minutes BETWEEN 1 AND 1440)
);

CREATE UNIQUE INDEX minecraft_reward_packs_server_name_key
  ON public.minecraft_reward_packs (server_id, lower(btrim(name)));

CREATE TABLE public.minecraft_reward_pack_items (
  pack_id uuid NOT NULL REFERENCES public.minecraft_reward_packs(id) ON DELETE CASCADE,
  reward_id uuid NOT NULL REFERENCES public.minecraft_channel_point_rewards(id) ON DELETE CASCADE,
  CONSTRAINT minecraft_reward_pack_items_pkey PRIMARY KEY (pack_id, reward_id)
);

CREATE INDEX minecraft_reward_pack_items_reward_id_idx ON public.minecraft_reward_pack_items (reward_id);

CREATE TABLE public.minecraft_rotations (
  server_id text NOT NULL,
  running boolean NOT NULL DEFAULT false,
  pack_id uuid REFERENCES public.minecraft_reward_packs(id) ON DELETE SET NULL,
  -- When the current pack went live.
  started_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minecraft_rotations_pkey PRIMARY KEY (server_id),
  CONSTRAINT minecraft_rotations_server_id_check CHECK (server_id ~ '^[a-z0-9-]{1,32}$')
);

CREATE INDEX minecraft_rotations_pack_id_idx ON public.minecraft_rotations (pack_id);

ALTER TABLE public.minecraft_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.minecraft_channel_point_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.minecraft_channel_point_reward_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.minecraft_reward_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.minecraft_reward_pack_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.minecraft_rotations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.minecraft_players, public.minecraft_channel_point_rewards,
  public.minecraft_channel_point_reward_instances, public.minecraft_reward_packs,
  public.minecraft_reward_pack_items, public.minecraft_rotations FROM anon, authenticated;
GRANT ALL ON TABLE public.minecraft_players, public.minecraft_channel_point_rewards,
  public.minecraft_channel_point_reward_instances, public.minecraft_reward_packs,
  public.minecraft_reward_pack_items, public.minecraft_rotations TO service_role;

CREATE OR REPLACE TRIGGER minecraft_players_updated_at
  BEFORE UPDATE ON public.minecraft_players
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER minecraft_channel_point_rewards_updated_at
  BEFORE UPDATE ON public.minecraft_channel_point_rewards
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER minecraft_reward_packs_updated_at
  BEFORE UPDATE ON public.minecraft_reward_packs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER minecraft_rotations_updated_at
  BEFORE UPDATE ON public.minecraft_rotations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Account deletion. The FK cascades cover a deleted auth user, but the Twitch
-- authorization-revoke path calls delete_user_data directly, and that function
-- lists its tables by hand. The server's rewards and packs aren't anyone's
-- personal data and stay; the account's link and its reward copies go. Body
-- otherwise unchanged from 20261113120000_smp_waitlist_entries.sql.

CREATE OR REPLACE FUNCTION public.delete_user_data(
  p_twitch_user_id text,
  p_reason text DEFAULT 'requested',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_user_id uuid;
  v_discord_user_id text;
BEGIN
  SELECT user_id INTO v_user_id
  FROM public.integrations_twitch
  WHERE twitch_user_id = p_twitch_user_id;

  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Read the Discord id before the integration rows go.
  SELECT discord_user_id INTO v_discord_user_id
  FROM public.integrations_discord
  WHERE user_id = v_user_id;

  PERFORM public.emit_platform_event(
    'user.deleted', v_user_id, p_actor_user_id,
    public.platform_event_identity(v_user_id) || jsonb_build_object(
      'reason', CASE WHEN p_reason IN ('requested', 'twitch_revoked', 'admin') THEN p_reason ELSE 'requested' END
    ) || CASE
      WHEN p_actor_user_id IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object(
        'actor_twitch_username', (SELECT twitch_username FROM public.integrations_twitch WHERE user_id = p_actor_user_id),
        'actor_avatar_url', (SELECT profile_image_url FROM public.integrations_twitch WHERE user_id = p_actor_user_id)
      )
    END
  );

  -- Server log (message.* events): drop the text of their messages now
  -- instead of waiting for the 30-day purge. Bulk-delete lines ('lines')
  -- aren't tied to one author and go with the purge.
  IF v_discord_user_id IS NOT NULL THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
    WHERE event_type LIKE 'message.%'
      AND payload->>'discord_user_id' = v_discord_user_id
      AND NOT (payload ? 'text_purged');
  END IF;

  -- Feedback and ticket events: the text they wrote goes too.
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['description', 'subject', 'contact', 'comment'])
  WHERE subject_user_id = v_user_id
    AND payload ?| ARRAY['description', 'subject', 'contact', 'comment'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymise rather than delete, so staff
  -- replies and the timeline still make sense.
  IF v_discord_user_id IS NOT NULL THEN
    UPDATE public.discord_ticket_messages
    SET author_discord_id = NULL, author_name = 'Deleted user', author_avatar_url = NULL,
        content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
    WHERE author_discord_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET actor_discord_id = NULL, actor_name = 'Deleted user'
    WHERE actor_discord_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET opener_discord_user_id = 'deleted', opener_name = 'Deleted user',
        subject = 'Removed', description = '', close_reason = NULL, feedback_comment = NULL,
        references_message_url = NULL
    WHERE opener_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET claimed_by_discord_user_id = NULL, claimed_by_name = 'Deleted user'
    WHERE claimed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET closed_by_discord_user_id = NULL, closed_by_name = 'Deleted user', close_reason = NULL
    WHERE closed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET close_requested_by = NULL
    WHERE close_requested_by = v_discord_user_id;

    UPDATE public.discord_tickets
    SET created_by_discord_user_id = NULL
    WHERE created_by_discord_user_id = v_discord_user_id;

    DELETE FROM public.discord_ticket_members WHERE discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_members SET added_by_discord_user_id = NULL
    WHERE added_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET target_discord_id = NULL, target_name = 'Deleted user'
    WHERE target_discord_id = v_discord_user_id;
  END IF;

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.pending_clips WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  DELETE FROM public.stream_events WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
  DELETE FROM public.commands WHERE channel_id = p_twitch_user_id;
  -- SW-107: clips other users filed in their folders stay, detached from this
  -- account. Their VOD goes below, so the link to it goes too.
  UPDATE public.clips c
  SET user_id = NULL, video_id = NULL, vod_offset = NULL
  WHERE c.user_id = v_user_id
    AND EXISTS (
      SELECT 1 FROM public.clip_folder_junction cfj
      WHERE cfj.clip_id = c.twitch_clip_id AND cfj.user_id <> v_user_id
    );
  -- clips must be deleted before vods: clips_video_id_fkey references vods.video_id.
  DELETE FROM public.clips WHERE user_id = v_user_id;
  DELETE FROM public.vods WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.clip_folders WHERE user_id = v_user_id;
  DELETE FROM public.testimonials WHERE user_id = v_user_id;
  DELETE FROM public.feedback WHERE user_id = v_user_id;
  DELETE FROM public.system_events WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.irl_geo_track WHERE user_id = v_user_id;
  DELETE FROM public.user_state_definitions WHERE user_id = v_user_id;
  DELETE FROM public.user_states WHERE user_id = v_user_id;
  DELETE FROM public.smp_waitlist_entries WHERE user_id = v_user_id;
  DELETE FROM public.minecraft_channel_point_reward_instances WHERE user_id = v_user_id;
  DELETE FROM public.minecraft_players WHERE user_id = v_user_id;
  -- user_roles rows go with the account; that isn't a revoke, so no event.
  PERFORM set_config('streamwizard.suppress_role_event', 'on', true);
  DELETE FROM public.user_roles WHERE user_id = v_user_id;
  DELETE FROM public.user_preferences WHERE user_id = v_user_id;
  DELETE FROM public.integrations_twitch WHERE user_id = v_user_id;
  DELETE FROM public.integrations WHERE user_id = v_user_id;
  DELETE FROM public.users WHERE id = v_user_id;

  RETURN v_user_id;
END;
$$;

ALTER FUNCTION public.delete_user_data(text, text, uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.delete_user_data(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(text, text, uuid) TO service_role;
