-- Birthdays in streamers' Discord servers. A member fills in their own day and
-- month, without a year, once per server. In the morning the bot posts one
-- message for everybody whose day it is, and can give them a role for 24 hours.
-- The same page can also say who has been in the server for a whole number of
-- years. Discord knows since when, so nothing is saved about that.
--
-- Service role only, both tables: the bot fills them, and the dashboard only
-- counts how many birthdays there are.

SET lock_timeout = '10s';

CREATE TABLE public.discord_birthdays (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  discord_user_id text NOT NULL CHECK (discord_user_id ~ '^[0-9]{1,20}$'),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  day smallint NOT NULL,
  -- Whether the form said that others can ask for the next birthdays. Who
  -- filled it in before that was switched on isn't in that list.
  listed boolean NOT NULL DEFAULT false,
  -- The last year this was celebrated in. Another date doesn't make it twice a year.
  celebrated_year smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, discord_user_id),
  -- A date that exists, 29 February too.
  CONSTRAINT discord_birthdays_day_check CHECK (
    day BETWEEN 1 AND CASE WHEN month = 2 THEN 29 WHEN month IN (4, 6, 9, 11) THEN 30 ELSE 31 END)
);

CREATE INDEX discord_birthdays_guild_id_date_idx ON public.discord_birthdays (guild_id, month, day);
-- For "Download my data" and for an account that is deleted.
CREATE INDEX discord_birthdays_discord_user_id_idx ON public.discord_birthdays (discord_user_id);

CREATE OR REPLACE TRIGGER discord_birthdays_updated_at
  BEFORE UPDATE ON public.discord_birthdays
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- The morning post of a server: which day it is at, and who is working on it.
-- Two rows per server at most, overwritten every day. Nobody's name is in it.
CREATE TABLE public.discord_birthday_posts (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('birthdays', 'server_birthdays')),
  -- In the time zone of the server.
  day date NOT NULL,
  -- How many are up of that day: somebody can still fill theirs in on the day itself.
  posts smallint NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  -- The first try of the post that is being made now. Null: none may have got through.
  first_tried_at timestamptz,
  -- Null: nothing more that day.
  next_try_at timestamptz DEFAULT now(),
  PRIMARY KEY (guild_id, kind)
);

ALTER TABLE public.discord_birthdays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_birthday_posts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_birthdays, public.discord_birthday_posts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_birthdays, public.discord_birthday_posts TO service_role;

ALTER TABLE public.discord_server_settings
  ADD COLUMN IF NOT EXISTS birthdays_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS birthday_channel_id text
    CONSTRAINT discord_server_settings_birthday_channel_id_check CHECK (birthday_channel_id ~ '^[0-9]{1,20}$'),
  ADD COLUMN IF NOT EXISTS birthday_message jsonb
    CONSTRAINT discord_server_settings_birthday_message_check CHECK (octet_length(birthday_message::text) <= 65536),
  -- For 24 hours. Null: no role.
  ADD COLUMN IF NOT EXISTS birthday_role_id text
    CONSTRAINT discord_server_settings_birthday_role_id_check CHECK (birthday_role_id ~ '^[0-9]{1,20}$'),
  -- From this hour on the clock of that time zone.
  ADD COLUMN IF NOT EXISTS birthday_hour smallint NOT NULL DEFAULT 10
    CONSTRAINT discord_server_settings_birthday_hour_check CHECK (birthday_hour BETWEEN 0 AND 23),
  ADD COLUMN IF NOT EXISTS birthday_time_zone text NOT NULL DEFAULT 'UTC'
    CONSTRAINT discord_server_settings_birthday_time_zone_check CHECK (
      char_length(birthday_time_zone) <= 64 AND (timestamptz '2000-01-01 00:00:00+00' AT TIME ZONE birthday_time_zone) IS NOT NULL),
  -- The people whose birthday it is get a notification.
  ADD COLUMN IF NOT EXISTS birthday_ping boolean NOT NULL DEFAULT true,
  -- Everybody can ask for the next birthdays.
  ADD COLUMN IF NOT EXISTS birthday_list boolean NOT NULL DEFAULT false,
  -- Also say who has been in the server for a whole number of years.
  ADD COLUMN IF NOT EXISTS birthday_server_years boolean NOT NULL DEFAULT false;

-- The role for the day goes through the same queue as every other role:
-- birthday:<guild>:<discord user>:<year>
ALTER TABLE public.discord_role_grants DROP CONSTRAINT IF EXISTS discord_role_grants_source_check;
ALTER TABLE public.discord_role_grants ADD CONSTRAINT discord_role_grants_source_check
  CHECK (source IN ('live', 'twitch', 'reward', 'workflow', 'birthday')) NOT VALID;
ALTER TABLE public.discord_role_grants VALIDATE CONSTRAINT discord_role_grants_source_check;

-- Whose birthday it is on a day, and wasn't celebrated yet that year. 29
-- February is on the 28th in a year without one.
CREATE FUNCTION public.due_discord_birthdays(p_guild_id text, p_day date)
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT b.discord_user_id
  FROM public.discord_birthdays b
  WHERE b.guild_id = p_guild_id
    AND b.month = extract(month FROM p_day)
    AND (b.day = extract(day FROM p_day)
      OR (b.month = 2 AND b.day = 29 AND extract(day FROM p_day) = 28 AND extract(month FROM p_day + 1) = 3))
    AND b.celebrated_year IS DISTINCT FROM extract(year FROM p_day)::smallint
  ORDER BY b.created_at, b.discord_user_id;
$$;
REVOKE ALL ON FUNCTION public.due_discord_birthdays(text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.due_discord_birthdays(text, date) TO service_role;

-- The morning posts that are due, one row per post. It is always about the day
-- it is now in the server: what was missed this morning still comes today, and
-- never tomorrow. A claim that is never finished can be taken again after a minute.
CREATE FUNCTION public.claim_discord_birthday_posts(p_limit integer DEFAULT 20)
RETURNS SETOF public.discord_birthday_posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_active CONSTANT text[] := ARRAY(SELECT s.guild_id FROM public.active_discord_servers('birthdays') s);
BEGIN
  RETURN QUERY
  WITH clock AS (
    SELECT x.guild_id, x.birthday_server_years, (now() AT TIME ZONE x.birthday_time_zone)::date AS today
    FROM public.discord_server_settings x
    WHERE x.guild_id = ANY (v_active)
      AND x.birthday_channel_id IS NOT NULL
      AND extract(hour FROM now() AT TIME ZONE x.birthday_time_zone) >= x.birthday_hour
  ), wanted AS (
    SELECT c.guild_id, k.kind, c.today
    FROM clock c
    CROSS JOIN (VALUES ('birthdays'), ('server_birthdays')) k(kind)
    LEFT JOIN public.discord_birthday_posts p ON p.guild_id = c.guild_id AND p.kind = k.kind
    WHERE (p.guild_id IS NULL OR p.day < c.today OR p.next_try_at <= now())
      AND (p.claimed_at IS NULL OR p.claimed_at <= now() - interval '1 minute')
      AND CASE WHEN k.kind = 'server_birthdays' THEN c.birthday_server_years
        ELSE EXISTS (SELECT 1 FROM public.due_discord_birthdays(c.guild_id, c.today)) END
    ORDER BY c.guild_id, k.kind
    LIMIT p_limit
  )
  INSERT INTO public.discord_birthday_posts AS p (guild_id, kind, day, claimed_at, first_tried_at)
  SELECT w.guild_id, w.kind, w.today, now(), now() FROM wanted w
  ON CONFLICT (guild_id, kind) DO UPDATE
  SET day = excluded.day,
      claimed_at = now(),
      posts = CASE WHEN p.day = excluded.day THEN p.posts ELSE 0 END,
      first_tried_at = CASE WHEN p.day = excluded.day THEN coalesce(p.first_tried_at, now()) ELSE now() END,
      next_try_at = now()
  -- Asked again on the row itself: another process may just have taken it.
  WHERE (p.day < excluded.day OR p.next_try_at <= now())
    AND (p.claimed_at IS NULL OR p.claimed_at <= now() - interval '1 minute')
  RETURNING p.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_discord_birthday_posts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_discord_birthday_posts(integer) TO service_role;

RESET lock_timeout;
