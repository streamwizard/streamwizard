-- Which invite link brings people in. Discord doesn't say which link somebody
-- used, so the bot compares the use counts before and after a join and stores
-- the answer here.
--
-- Service role only, both tables: the bot writes them, and the dashboard reads
-- them after checking whose server it is.

CREATE TABLE public.discord_invite_links (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 100),
  -- What the streamer calls the link ("YouTube", "Twitch panel").
  name text CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  source text NOT NULL DEFAULT 'discord' CHECK (source IN ('discord', 'dashboard', 'voice', 'vanity')),
  channel_id text CHECK (channel_id ~ '^[0-9]{1,20}$'),
  inviter_discord_user_id text CHECK (inviter_discord_user_id ~ '^[0-9]{1,20}$'),
  -- Discord's use count when we last looked.
  last_uses integer NOT NULL DEFAULT 0 CHECK (last_uses >= 0),
  max_uses integer CHECK (max_uses >= 0),
  invite_created_at timestamptz,
  expires_at timestamptz,
  gone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, code)
);

CREATE INDEX discord_invite_links_inviter_idx ON public.discord_invite_links (inviter_discord_user_id)
  WHERE inviter_discord_user_id IS NOT NULL;
CREATE INDEX discord_invite_links_gone_at_idx ON public.discord_invite_links (gone_at) WHERE gone_at IS NOT NULL;

CREATE OR REPLACE TRIGGER discord_invite_links_updated_at
  BEFORE UPDATE ON public.discord_invite_links
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- One row per time somebody joined. The person is only kept while they are in
-- the server, to find their row when they leave. After that the row is a count.
CREATE TABLE public.discord_invite_joins (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  -- Null: we couldn't tell which link it was. No foreign key: a link's row can go first.
  code text CHECK (char_length(code) BETWEEN 1 AND 100),
  discord_user_id text CHECK (discord_user_id ~ '^[0-9]{1,20}$'),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  CONSTRAINT discord_invite_joins_left_check CHECK (left_at IS NULL OR discord_user_id IS NULL)
);

CREATE UNIQUE INDEX discord_invite_joins_here_key ON public.discord_invite_joins (guild_id, discord_user_id)
  WHERE left_at IS NULL;
CREATE INDEX discord_invite_joins_guild_joined_idx ON public.discord_invite_joins (guild_id, joined_at);
CREATE INDEX discord_invite_joins_guild_code_idx ON public.discord_invite_joins (guild_id, code);
CREATE INDEX discord_invite_joins_discord_user_id_idx ON public.discord_invite_joins (discord_user_id)
  WHERE discord_user_id IS NOT NULL;

ALTER TABLE public.discord_invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_invite_joins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_invite_links, public.discord_invite_joins FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_invite_links, public.discord_invite_joins TO service_role;

-- How many people each link brought in since p_since (null: ever), and how many
-- of those are still in the server. Best link first. Two rows have no code:
-- source 'voice' is every link made for a temporary voice channel together, and
-- source null is the joins we couldn't tie to a link.
CREATE FUNCTION public.discord_invite_stats(p_guild_id text, p_since timestamptz DEFAULT NULL)
RETURNS TABLE (code text, source text, joined bigint, still_here bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    CASE WHEN l.source = 'voice' THEN NULL ELSE j.code END,
    l.source,
    count(*),
    count(*) FILTER (WHERE j.left_at IS NULL)
  FROM public.discord_invite_joins j
  LEFT JOIN public.discord_invite_links l ON l.guild_id = j.guild_id AND l.code = j.code
  WHERE j.guild_id = p_guild_id
    AND (p_since IS NULL OR j.joined_at >= p_since)
  GROUP BY 1, 2
  ORDER BY 3 DESC, 4 DESC, 1;
$$;
REVOKE ALL ON FUNCTION public.discord_invite_stats(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_invite_stats(text, timestamptz) TO service_role;
