-- Commands people type in Twitch chat (!socials) and in the streamer's Discord
-- servers (!socials and /socials): one row works on both.
--
-- A default command (@repo/commands, builtins.ts) has a row only once the
-- streamer switched it on or changed it. The old tables (commands,
-- custom_commands, default_chat_commands) stay until every bot reads this one.

SET lock_timeout = '10s';

CREATE TABLE public.chat_commands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- Without the "!" or "/". The first one is its name, the rest also work.
  names       text[] NOT NULL
    CHECK (cardinality(names) BETWEEN 1 AND 10 AND array_position(names, NULL) IS NULL AND pg_column_size(names) <= 1000),
  -- Which default command it is. Null: one of the streamer's own.
  builtin     text CHECK (builtin ~ '^[a-z_]{1,30}$'),
  -- What the bot says. Null: the text the default command comes with.
  answer      text CHECK (char_length(answer) BETWEEN 1 AND 500),
  -- What Discord shows in its list of slash commands.
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 100),
  enabled     boolean NOT NULL DEFAULT true,
  on_twitch   boolean NOT NULL DEFAULT true,
  on_discord  boolean NOT NULL DEFAULT true,
  -- Who may use it, per platform (@repo/commands, schema.ts).
  twitch_who  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(twitch_who) = 'object' AND octet_length(twitch_who::text) <= 20000),
  discord_who jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(discord_who) = 'object' AND octet_length(discord_who::text) <= 4000),
  cooldown    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(cooldown) = 'object' AND octet_length(cooldown::text) <= 200),
  active_when text NOT NULL DEFAULT 'always' CHECK (active_when IN ('always', 'live', 'offline')),
  -- The saved value it adds to: {"scope": "channel" | "viewer", "key": "deaths", "by": 1}.
  counts      jsonb CHECK (jsonb_typeof(counts) = 'object' AND octet_length(counts::text) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, builtin),
  CONSTRAINT chat_commands_says_something CHECK (builtin IS NOT NULL OR answer IS NOT NULL)
);

COMMENT ON TABLE public.chat_commands IS
  'Commands of a streamer, for Twitch chat and their Discord servers. At most 100 per streamer.';

CREATE TRIGGER chat_commands_row_cap
  BEFORE INSERT ON public.chat_commands
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '100');

CREATE TRIGGER chat_commands_updated_at
  BEFORE UPDATE ON public.chat_commands
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.chat_commands ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chat_commands FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.chat_commands TO authenticated;
GRANT ALL ON TABLE public.chat_commands TO service_role;

CREATE POLICY "Users manage own chat commands"
  ON public.chat_commands FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Every name once per streamer, other names included. A trigger keeps this
-- list, so two saves at the same moment can't take one name.
-- ---------------------------------------------------------------------------

CREATE TABLE public.chat_command_names (
  user_id    uuid NOT NULL,
  name       text NOT NULL CHECK (name ~ '^[a-z0-9_]{1,30}$'),
  command_id uuid NOT NULL REFERENCES public.chat_commands (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, name)
);

COMMENT ON TABLE public.chat_command_names IS
  'The names of chat_commands, once per streamer. Kept by a trigger; nothing else reads or writes it.';

CREATE INDEX chat_command_names_command_id_idx ON public.chat_command_names (command_id);

ALTER TABLE public.chat_command_names ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.chat_command_names FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.chat_command_names TO service_role;

-- Security definer: the owner has no rights on the list. It only writes the
-- names of the row that the policies of chat_commands just let through.
CREATE FUNCTION public.keep_chat_command_names()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.chat_command_names WHERE command_id = NEW.id;
  INSERT INTO public.chat_command_names (user_id, name, command_id)
  SELECT NEW.user_id, n, NEW.id FROM pg_catalog.unnest(NEW.names) n;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_chat_command_names() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER chat_commands_names
  AFTER INSERT OR UPDATE OF names, user_id ON public.chat_commands
  FOR EACH ROW EXECUTE FUNCTION public.keep_chat_command_names();

-- ---------------------------------------------------------------------------
-- What is switched on now keeps working. It was for Twitch only, so it stays
-- there until the streamer says otherwise. Texts in the old ${...} form had no
-- page to make them on, and are left out. So is !clip: it never made a clip,
-- and a workflow can ("Create a clip").
-- ---------------------------------------------------------------------------

INSERT INTO public.chat_commands (user_id, names, builtin, answer, on_discord)
SELECT DISTINCT ON (i.user_id, lower(ltrim(d.command, '!')))
       i.user_id, ARRAY[lower(ltrim(d.command, '!'))], lower(ltrim(d.command, '!')),
       CASE WHEN lower(d.command) = '!discord' THEN d.message END, false
FROM public.commands c
JOIN public.default_chat_commands d ON d.id = c.default_command_id
JOIN public.integrations_twitch i ON i.twitch_user_id = c.channel_id
WHERE c.enabled AND i.user_id IS NOT NULL
  AND lower(d.command) IN ('!discord', '!commands', '!uptime', '!followage');

INSERT INTO public.chat_commands (user_id, names, answer, on_discord)
SELECT DISTINCT ON (i.user_id, lower(ltrim(u.command, '!')))
       i.user_id, ARRAY[lower(ltrim(u.command, '!'))], u.message, false
FROM public.commands c
JOIN public.custom_commands u ON u.id = c.custom_command_id
JOIN public.integrations_twitch i ON i.twitch_user_id = c.channel_id
WHERE c.enabled AND i.user_id IS NOT NULL
  AND lower(ltrim(u.command, '!')) ~ '^[a-z0-9_]{1,30}$'
  AND char_length(u.message) BETWEEN 1 AND 500 AND u.message !~ '\$\{'
  AND NOT EXISTS (
    SELECT 1 FROM public.chat_command_names n
    WHERE n.user_id = i.user_id AND n.name = lower(ltrim(u.command, '!')))
ORDER BY i.user_id, lower(ltrim(u.command, '!')), u.created_at;

RESET lock_timeout;
