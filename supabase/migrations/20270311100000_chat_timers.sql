-- Timers: messages the bot says in Twitch chat by itself, every so many minutes
-- while the streamer is live and chat is active. The workflow engine posts them.

SET lock_timeout = '10s';

CREATE TABLE public.chat_timers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- For the streamer, and what mods type after !timer.
  name              text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40 AND char_length(name) <= 40),
  -- Said in turn, one each time.
  messages          text[] NOT NULL
    CHECK (cardinality(messages) BETWEEN 1 AND 10 AND array_position(messages, NULL) IS NULL AND '' <> ALL (messages) AND pg_column_size(messages) <= 25000),
  every_minutes     integer NOT NULL DEFAULT 15 CHECK (every_minutes BETWEEN 5 AND 1440),
  -- How many chat messages there have to be since its last one. 0: it doesn't wait for chat.
  min_chat_messages integer NOT NULL DEFAULT 5 CHECK (min_chat_messages BETWEEN 0 AND 1000),
  -- As a Twitch announcement, from the streamer's own account.
  highlight         boolean NOT NULL DEFAULT false,
  enabled           boolean NOT NULL DEFAULT true,

  -- Kept by the engine and the trigger below; the streamer only reads these.
  enabled_at        timestamptz NOT NULL DEFAULT now(),
  last_posted_at    timestamptz,
  -- How many messages it said so far: whose turn it is.
  posts             integer NOT NULL DEFAULT 0,
  -- It is time, but chat is too quiet: how many messages are still missing.
  messages_missing  integer CHECK (messages_missing > 0),
  -- Why its last message didn't get into chat.
  problem           text CHECK (char_length(problem) BETWEEN 1 AND 500),

  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.chat_timers IS
  'Messages the bot says in a streamer''s Twitch chat by itself. At most 20 per streamer.';

CREATE UNIQUE INDEX chat_timers_user_id_name_idx ON public.chat_timers (user_id, lower(name));

CREATE TRIGGER chat_timers_row_cap
  BEFORE INSERT ON public.chat_timers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '20');

CREATE TRIGGER chat_timers_updated_at
  BEFORE UPDATE ON public.chat_timers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Switched on, a timer starts counting its minutes. What it waited for or why
-- it didn't work was about how it was before the change.
CREATE FUNCTION public.restart_chat_timer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.messages_missing := NULL;
  NEW.problem := NULL;
  IF NEW.enabled AND NOT OLD.enabled THEN
    NEW.enabled_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.restart_chat_timer() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER chat_timers_restart
  BEFORE UPDATE ON public.chat_timers
  FOR EACH ROW
  WHEN ((OLD.messages, OLD.every_minutes, OLD.min_chat_messages, OLD.highlight, OLD.enabled)
    IS DISTINCT FROM (NEW.messages, NEW.every_minutes, NEW.min_chat_messages, NEW.highlight, NEW.enabled))
  EXECUTE FUNCTION public.restart_chat_timer();

ALTER TABLE public.chat_timers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chat_timers FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.chat_timers TO authenticated;
GRANT INSERT (user_id, name, messages, every_minutes, min_chat_messages, highlight, enabled),
  UPDATE (name, messages, every_minutes, min_chat_messages, highlight, enabled)
  ON TABLE public.chat_timers TO authenticated;
GRANT ALL ON TABLE public.chat_timers TO service_role;

CREATE POLICY "Users manage own chat timers"
  ON public.chat_timers FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- The timers that are on, of the channels that are live now. For the engine, once a minute.
CREATE FUNCTION public.running_chat_timers()
RETURNS TABLE (
  id uuid,
  user_id uuid,
  broadcaster_id text,
  stream_started_at timestamptz,
  every_minutes integer,
  min_chat_messages integer,
  enabled_at timestamptz,
  last_posted_at timestamptz,
  posts integer,
  messages_missing integer
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT t.id, t.user_id, l.broadcaster_id, l.stream_started_at, t.every_minutes, t.min_chat_messages, t.enabled_at, t.last_posted_at, t.posts, t.messages_missing
  FROM public.broadcaster_live_status l
  JOIN public.integrations_twitch i ON i.twitch_user_id = l.broadcaster_id
  JOIN public.chat_timers t ON t.user_id = i.user_id AND t.enabled
  WHERE l.is_live
  ORDER BY t.id
$$;
REVOKE ALL ON FUNCTION public.running_chat_timers() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.running_chat_timers() TO service_role;

-- !timer is a ready-made command that is a workflow (@repo/workflows, templates/ready-made.ts).
ALTER TABLE public.workflows
  DROP CONSTRAINT workflows_ready_made_check,
  ADD CONSTRAINT workflows_ready_made_check
    CHECK (ready_made IN ('settitle', 'setgame', 'cmd', 'uptime', 'title', 'game', 'followage', 'accountage', 'quote', 'addquote', 'removequote', 'timer'));

RESET lock_timeout;
