-- Discord servers of streamers that use our bot, with their settings.
--
-- A row here is what makes a server a streamer's: the bot does nothing in a
-- server without one. StreamWizard's own server never gets a row; its settings
-- stay in the older tables.
--
-- Service role only, all four tables: the dashboard's server actions, the bot
-- and rest-api read and write them, after checking whose server it is.

CREATE TABLE public.discord_servers (
  guild_id text PRIMARY KEY CHECK (guild_id ~ '^[0-9]{1,20}$'),
  -- RESTRICT: the server's data hangs on this row, so an account only goes
  -- after delete_discord_server_data() ran for each of its servers.
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  icon_hash text CHECK (char_length(icon_hash) <= 64),
  added_by_discord_user_id text CHECK (added_by_discord_user_id ~ '^[0-9]{1,20}$'),
  added_at timestamptz NOT NULL DEFAULT now(),
  access_lost_at timestamptz,
  ended_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Nobody left to check means that the access is lost.
  CONSTRAINT discord_servers_access_check CHECK (added_by_discord_user_id IS NOT NULL OR access_lost_at IS NOT NULL)
);
COMMENT ON COLUMN public.discord_servers.added_by_discord_user_id IS 'The Discord account that added the bot. The server stops when it can no longer manage the server. Null: that person deleted their account, so the owner has to add the bot again.';
COMMENT ON COLUMN public.discord_servers.access_lost_at IS 'Since when that account can no longer manage the server.';
COMMENT ON COLUMN public.discord_servers.ended_at IS 'When we first saw that the server may not start anything any more. Null while it may.';
COMMENT ON COLUMN public.discord_servers.removed_at IS 'When the bot left or was removed.';

CREATE INDEX discord_servers_user_id_idx ON public.discord_servers (user_id);

CREATE OR REPLACE TRIGGER discord_servers_updated_at
  BEFORE UPDATE ON public.discord_servers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Servers staff switched the bot off for. No foreign key to discord_servers on
-- purpose: a block outlives the server's data and its owner.
CREATE TABLE public.discord_blocked_servers (
  guild_id text PRIMARY KEY CHECK (guild_id ~ '^[0-9]{1,20}$'),
  blocked_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discord_blocked_servers_blocked_by_idx ON public.discord_blocked_servers (blocked_by)
  WHERE blocked_by IS NOT NULL;

-- One row per server, made with the server. Every switch starts off. Tickets
-- have theirs in discord_ticket_settings.
CREATE TABLE public.discord_server_settings (
  guild_id text PRIMARY KEY REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  alerts_enabled boolean NOT NULL DEFAULT false,
  clips_enabled boolean NOT NULL DEFAULT false,
  recap_enabled boolean NOT NULL DEFAULT false,
  live_role_enabled boolean NOT NULL DEFAULT false,
  schedule_enabled boolean NOT NULL DEFAULT false,
  twitch_roles_enabled boolean NOT NULL DEFAULT false,
  welcome_enabled boolean NOT NULL DEFAULT false,
  join_role_enabled boolean NOT NULL DEFAULT false,
  stats_enabled boolean NOT NULL DEFAULT false,
  voice_enabled boolean NOT NULL DEFAULT false,
  invites_enabled boolean NOT NULL DEFAULT false,
  recap_channel_id text CHECK (recap_channel_id ~ '^[0-9]{1,20}$'),
  recap_text text CHECK (char_length(recap_text) <= 1500),
  live_role_id text CHECK (live_role_id ~ '^[0-9]{1,20}$'),
  welcome_channel_id text CHECK (welcome_channel_id ~ '^[0-9]{1,20}$'),
  welcome_message jsonb CHECK (octet_length(welcome_message::text) <= 65536),
  join_role_id text CHECK (join_role_id ~ '^[0-9]{1,20}$'),
  -- The message with the button that links a Twitch account.
  link_channel_id text CHECK (link_channel_id ~ '^[0-9]{1,20}$'),
  link_message_id text CHECK (link_message_id ~ '^[0-9]{1,20}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER discord_server_settings_updated_at
  BEFORE UPDATE ON public.discord_server_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- What doesn't work right now, for the dashboard. subject_id names the one
-- target, rule or channel it is about; '' is the whole feature.
CREATE TABLE public.discord_server_problems (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  feature text NOT NULL CHECK (feature ~ '^[a-z_]{1,40}$'),
  code text NOT NULL CHECK (code ~ '^[a-z_]{1,60}$'),
  subject_id text NOT NULL DEFAULT '' CHECK (char_length(subject_id) <= 100),
  -- A short sentence we wrote ourselves, never an answer from Discord or Twitch.
  detail text CHECK (char_length(detail) <= 500),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, feature, code, subject_id)
);

ALTER TABLE public.discord_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_blocked_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_server_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_server_problems ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_servers, public.discord_blocked_servers, public.discord_server_settings,
  public.discord_server_problems FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_servers, public.discord_blocked_servers,
  public.discord_server_settings, public.discord_server_problems TO service_role;

-- The servers that may start things: the bot is in it, the account that added
-- it still manages it, staff didn't block it, the owner isn't banned and has a
-- plan that counts. With a feature ('alerts', 'tickets', ...): only those with
-- that switch on. The one place in the database that says "active".
CREATE FUNCTION public.active_discord_servers(p_feature text DEFAULT NULL)
RETURNS SETOF public.discord_servers
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_feature <> 'tickets' AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.discord_server_settings'::regclass
      AND a.attname = p_feature || '_enabled' AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'unknown Discord feature: %', p_feature USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT s.*
  FROM public.discord_servers s
  WHERE s.removed_at IS NULL
    AND s.access_lost_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.discord_blocked_servers b WHERE b.guild_id = s.guild_id)
    AND NOT EXISTS (SELECT 1 FROM auth.users a WHERE a.id = s.user_id AND a.banned_until > now())
    AND EXISTS (
      SELECT 1
      FROM public.user_subscriptions u
      JOIN public.plans p ON p.id = u.plan_id
      WHERE u.user_id = s.user_id
        AND p.product_id = 'discord_bot'
        AND public.plan_counts(u.status, u.current_period_end)
    )
    AND CASE
      WHEN p_feature IS NULL THEN true
      WHEN p_feature = 'tickets' THEN EXISTS (
        SELECT 1 FROM public.discord_ticket_settings t WHERE t.guild_id = s.guild_id AND t.enabled)
      ELSE EXISTS (
        SELECT 1 FROM public.discord_server_settings x
        WHERE x.guild_id = s.guild_id AND (to_jsonb(x) ->> (p_feature || '_enabled'))::boolean)
    END;
END;
$$;
REVOKE ALL ON FUNCTION public.active_discord_servers(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.active_discord_servers(text) TO service_role;
