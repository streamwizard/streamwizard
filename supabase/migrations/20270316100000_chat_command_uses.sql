-- How often each command is used: a total per day and platform, for the "Used"
-- column on the Commands page. Never who used it.
--
-- The bots add these up in memory and save them once a minute.

SET lock_timeout = '10s';

CREATE TABLE public.chat_command_uses (
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- No foreign key: the totals of a deleted command stay, with its name.
  command_id uuid NOT NULL,
  -- In UTC.
  day        date NOT NULL,
  platform   text NOT NULL CHECK (platform IN ('twitch', 'discord')),
  -- What it was called at the last use of that day, without the "!".
  name       text NOT NULL CHECK (char_length(name) <= 30),
  uses       integer NOT NULL CHECK (uses > 0),
  PRIMARY KEY (user_id, command_id, day, platform)
);

COMMENT ON TABLE public.chat_command_uses IS
  'How often each command was used per day (UTC) and platform. No viewers. Kept for 13 months, also after the command is deleted.';

-- For purge_chat_command_uses(), which looks for old rows of every streamer.
CREATE INDEX chat_command_uses_day_idx ON public.chat_command_uses (day);

ALTER TABLE public.chat_command_uses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chat_command_uses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.chat_command_uses TO authenticated;
GRANT ALL ON TABLE public.chat_command_uses TO service_role;

CREATE POLICY "Users read how often own commands are used"
  ON public.chat_command_uses FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- Adds what a bot counted: [{"command_id", "platform", "day", "uses"}]. The owner
-- and the name come from the command, so one that was just deleted is left out.
-- In a fixed order, so two bots that save at the same moment don't wait for each other.
CREATE FUNCTION public.add_chat_command_uses(p_uses jsonb)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.chat_command_uses AS saved (user_id, command_id, day, platform, name, uses)
  SELECT c.user_id, c.id, u.day, u.platform, c.names[1], sum(u.uses)::integer
  FROM pg_catalog.jsonb_to_recordset(p_uses) AS u(command_id uuid, platform text, day date, uses integer)
  JOIN public.chat_commands c ON c.id = u.command_id
  GROUP BY c.user_id, c.id, u.day, u.platform, c.names[1]
  ORDER BY c.user_id, c.id, u.day, u.platform
  ON CONFLICT (user_id, command_id, day, platform)
  DO UPDATE SET uses = saved.uses + EXCLUDED.uses, name = EXCLUDED.name;
$$;
REVOKE ALL ON FUNCTION public.add_chat_command_uses(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_chat_command_uses(jsonb) TO service_role;

-- The totals of one streamer per command, both platforms together.
CREATE FUNCTION public.count_chat_command_uses(p_user_id uuid)
RETURNS TABLE (command_id uuid, last_year bigint, last_month bigint)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT u.command_id,
         sum(u.uses),
         coalesce(sum(u.uses) FILTER (WHERE u.day > (now() AT TIME ZONE 'utc')::date - 30), 0)
  FROM public.chat_command_uses u
  WHERE u.user_id = p_user_id
    AND u.day > ((now() AT TIME ZONE 'utc')::date - interval '12 months')::date
  GROUP BY u.command_id;
$$;
REVOKE ALL ON FUNCTION public.count_chat_command_uses(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_chat_command_uses(uuid) TO authenticated, service_role;

-- At most p_batch rows at a time, the oldest first.
CREATE FUNCTION public.purge_chat_command_uses(p_batch integer DEFAULT 20000)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.chat_command_uses WHERE (user_id, command_id, day, platform) IN (
    SELECT o.user_id, o.command_id, o.day, o.platform FROM public.chat_command_uses o
    WHERE o.day < (now() - interval '13 months')::date ORDER BY o.day LIMIT p_batch);
$$;
REVOKE ALL ON FUNCTION public.purge_chat_command_uses(integer) FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('purge-chat-command-uses', '43 * * * *', $$ SELECT public.purge_chat_command_uses(); $$);

RESET lock_timeout;
