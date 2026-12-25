-- Which invite link brings people in. Discord doesn't say which link somebody
-- used, so the bot compares the use counts before and after a join and stores
-- the answer here.
--
-- Service role only, all three tables: the bot writes them, and the dashboard
-- reads them after checking whose server it is.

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
  -- This person came in with others, and who of them used which link isn't known:
  -- only how many used each one, in the rows of discord_invite_crowds with this
  -- guild and crowd_at.
  crowd_at timestamptz,
  CONSTRAINT discord_invite_joins_left_check CHECK (left_at IS NULL OR discord_user_id IS NULL),
  CONSTRAINT discord_invite_joins_crowd_check CHECK (crowd_at IS NULL OR code IS NULL)
);

CREATE UNIQUE INDEX discord_invite_joins_here_key ON public.discord_invite_joins (guild_id, discord_user_id)
  WHERE left_at IS NULL;
CREATE INDEX discord_invite_joins_guild_joined_idx ON public.discord_invite_joins (guild_id, joined_at);
CREATE INDEX discord_invite_joins_guild_code_idx ON public.discord_invite_joins (guild_id, code);
CREATE INDEX discord_invite_joins_discord_user_id_idx ON public.discord_invite_joins (discord_user_id)
  WHERE discord_user_id IS NOT NULL;

-- When people come in through different links within the same seconds (a raid, a
-- shoutout), it's clear how often each link was used, but not by whom. Then
-- everybody has a row in discord_invite_joins without a link, and how many
-- people each link brought in is here. Nobody's id: it can't be told whose row
-- belongs to which link. Fewer people here than rows with this crowd_at: of the
-- rest nobody knows a link. Written by save_discord_invite_crowd() only.
CREATE TABLE public.discord_invite_crowds (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  -- No foreign key, as in discord_invite_joins.
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 100),
  -- When the last of them joined. The rows with the same guild and time are one crowd.
  crowd_at timestamptz NOT NULL,
  people integer NOT NULL CHECK (people > 0),
  PRIMARY KEY (guild_id, code, crowd_at)
);

ALTER TABLE public.discord_invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_invite_joins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_invite_crowds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_invite_links, public.discord_invite_joins, public.discord_invite_crowds
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_invite_links, public.discord_invite_joins, public.discord_invite_crowds
  TO service_role;

-- Saves how many people each link brought in ({"code": people}) for joins that
-- are saved already, without a link. p_joined_at has the moment of each of them:
-- that also finds the row of somebody who left again. There can be more of them
-- than people in p_links: somebody among them came in without a link, and then
-- p_links has the uses that were seen.
--
-- A join is in one crowd at most, so nobody counts twice when the same crowd
-- comes again (an answer got lost, or two bots run during a deploy, which can
-- also draw the line between two crowds in another place). Unless every one of
-- these joins is there and still free, nothing is saved and the answer is false:
-- those people stay unknown.
--
-- With one link for all of them it's clear who used it, only later than their
-- joins were saved (Discord gave no answer for a while). Then it's their link.
CREATE FUNCTION public.save_discord_invite_crowd(p_guild_id text, p_joined_at timestamptz[], p_links jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_crowd_at CONSTANT timestamptz := (SELECT max(moment) FROM unnest(p_joined_at) moment);
  v_codes CONSTANT text[] := ARRAY(SELECT jsonb_object_keys(p_links));
  v_in_links CONSTANT bigint := (SELECT COALESCE(sum(people::integer), 0) FROM jsonb_each_text(p_links) l(code, people));
  v_joins bigint[];
BEGIN
  IF v_in_links NOT BETWEEN 1 AND COALESCE(cardinality(p_joined_at), 0) THEN
    RAISE EXCEPTION 'a crowd has at least one link, and never more uses than people' USING ERRCODE = '22023';
  END IF;

  -- Always in the same order, so two bots wait for each other instead of getting stuck.
  v_joins := ARRAY(
    SELECT j.id FROM public.discord_invite_joins j
    WHERE j.guild_id = p_guild_id AND j.joined_at = ANY (p_joined_at) AND j.code IS NULL AND j.crowd_at IS NULL
    ORDER BY j.id
    FOR UPDATE);
  IF cardinality(v_joins) <> cardinality(p_joined_at) THEN
    RETURN false;
  END IF;

  IF cardinality(v_codes) = 1 AND v_in_links = cardinality(p_joined_at) THEN
    UPDATE public.discord_invite_joins SET code = v_codes[1] WHERE id = ANY (v_joins);
    RETURN true;
  END IF;

  UPDATE public.discord_invite_joins SET crowd_at = v_crowd_at WHERE id = ANY (v_joins);
  -- Two crowds can end in the same millisecond.
  INSERT INTO public.discord_invite_crowds AS known (guild_id, code, crowd_at, people)
    SELECT p_guild_id, l.code, v_crowd_at, l.people::integer FROM jsonb_each_text(p_links) l(code, people)
    ON CONFLICT (guild_id, code, crowd_at) DO UPDATE SET people = known.people + EXCLUDED.people;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.save_discord_invite_crowd(text, timestamptz[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_discord_invite_crowd(text, timestamptz[], jsonb) TO service_role;

-- How many people each link brought in since p_since (null: ever). Best link
-- first. in_crowds is how many of them came in a crowd: nobody can say which of
-- those left again, so still_here is only about the others. Two rows have no
-- code: source 'voice' is every link made for a temporary voice channel
-- together, and source null is the joins we couldn't tie to a link in any way,
-- in_crowds of them in a crowd that others came to through a link.
-- All rows together are all joins, because a crowd counts as a whole: by the
-- moment the last of them joined.
CREATE FUNCTION public.discord_invite_stats(p_guild_id text, p_since timestamptz DEFAULT NULL)
RETURNS TABLE (code text, source text, joined bigint, still_here bigint, in_crowds bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    CASE WHEN l.source = 'voice' THEN NULL ELSE c.code END,
    l.source,
    sum(c.joined)::bigint,
    sum(c.still_here)::bigint,
    sum(c.in_crowds)::bigint
  FROM (
    SELECT j.code, count(*) AS joined, count(*) FILTER (WHERE j.left_at IS NULL) AS still_here, 0 AS in_crowds
    FROM public.discord_invite_joins j
    WHERE j.guild_id = p_guild_id AND j.crowd_at IS NULL AND (p_since IS NULL OR j.joined_at >= p_since)
    GROUP BY j.code
    UNION ALL
    SELECT w.code, sum(w.people), 0, sum(w.people)
    FROM public.discord_invite_crowds w
    WHERE w.guild_id = p_guild_id AND (p_since IS NULL OR w.crowd_at >= p_since)
    GROUP BY w.code
    UNION ALL
    SELECT NULL, came.people - used.people, 0, came.people - used.people
    FROM (
      SELECT count(*) AS people FROM public.discord_invite_joins j
      WHERE j.guild_id = p_guild_id AND j.crowd_at IS NOT NULL AND (p_since IS NULL OR j.crowd_at >= p_since)
    ) came, (
      SELECT COALESCE(sum(w.people), 0) AS people FROM public.discord_invite_crowds w
      WHERE w.guild_id = p_guild_id AND (p_since IS NULL OR w.crowd_at >= p_since)
    ) used
    WHERE came.people > used.people
  ) c
  LEFT JOIN public.discord_invite_links l ON l.guild_id = p_guild_id AND l.code = c.code
  GROUP BY 1, 2
  ORDER BY 3 DESC, 4 DESC, 1;
$$;
REVOKE ALL ON FUNCTION public.discord_invite_stats(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_invite_stats(text, timestamptz) TO service_role;
