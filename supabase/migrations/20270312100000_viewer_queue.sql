-- The viewer queue: people type !join in Twitch chat to play along, and the
-- streamer takes the next ones. The Twitch bot fills it, the dashboard and the
-- workflow engine take from it.

SET lock_timeout = '10s';

CREATE TABLE public.viewer_queues (
  user_id          uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  players_per_game integer NOT NULL DEFAULT 4 CHECK (players_per_game BETWEEN 1 AND 50),
  max_waiting      integer NOT NULL DEFAULT 50 CHECK (max_waiting BETWEEN 1 AND 500),
  -- They have to type their name in the game after !join.
  ask_game_name    boolean NOT NULL DEFAULT false,
  -- Who played less this stream goes first.
  new_first        boolean NOT NULL DEFAULT true,
  subs_first       boolean NOT NULL DEFAULT false,
  -- What the bot says in chat when somebody is up. Empty: nothing.
  turn_text        text NOT NULL DEFAULT 'It''s your turn: {{ event.names }}. Get ready!' CHECK (char_length(turn_text) <= 500),
  is_open          boolean NOT NULL DEFAULT false,

  -- Kept by the functions and the trigger below; the streamer only reads these.
  opened_at        timestamptz,
  -- Goes up each time the next ones are taken. Whoever has this number is playing now.
  round            integer NOT NULL DEFAULT 0,
  round_at         timestamptz,
  -- The workflow step that took them, so a second try of it doesn't take more.
  round_key        text CHECK (char_length(round_key) <= 200),
  -- The last round the bot told chat about.
  announced_round  integer NOT NULL DEFAULT 0,

  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.viewer_queues IS
  'The queue of a streamer for viewers who want to play along: how it works, and if it is open.';

CREATE TRIGGER viewer_queues_updated_at
  BEFORE UPDATE ON public.viewer_queues
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE FUNCTION public.note_viewer_queue_opened()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_open AND (TG_OP = 'INSERT' OR NOT OLD.is_open) THEN
    NEW.opened_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.note_viewer_queue_opened() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER viewer_queues_opened
  BEFORE INSERT OR UPDATE OF is_open ON public.viewer_queues
  FOR EACH ROW EXECUTE FUNCTION public.note_viewer_queue_opened();

CREATE TABLE public.viewer_queue_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES public.viewer_queues (user_id) ON DELETE CASCADE,
  twitch_user_id text NOT NULL CHECK (char_length(twitch_user_id) BETWEEN 1 AND 40),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  game_name      text CHECK (char_length(game_name) BETWEEN 1 AND 50),
  is_subscriber  boolean NOT NULL DEFAULT false,
  -- Since when they wait. Null: they don't, they play or played.
  joined_at      timestamptz,
  -- The streamer moved them to the top. The last one who was moved comes first.
  moved_up_at    timestamptz,
  -- The last round they were taken in. Somebody who plays can already wait for the next game.
  playing_round  integer,
  games_played   integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, twitch_user_id)
);

COMMENT ON TABLE public.viewer_queue_entries IS
  'Viewers in a streamer''s queue. Gone when the queue is emptied, which happens by itself after the stream.';

ALTER TABLE public.viewer_queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.viewer_queue_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.viewer_queues, public.viewer_queue_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.viewer_queues, public.viewer_queue_entries TO authenticated;
-- user_id too: an upsert sets every column it is given. The policy keeps it theirs.
GRANT INSERT (user_id, players_per_game, max_waiting, ask_game_name, new_first, subs_first, turn_text, is_open),
  UPDATE (user_id, players_per_game, max_waiting, ask_game_name, new_first, subs_first, turn_text, is_open)
  ON TABLE public.viewer_queues TO authenticated;
GRANT ALL ON TABLE public.viewer_queues, public.viewer_queue_entries TO service_role;

CREATE POLICY "Users see own viewer queue"
  ON public.viewer_queues FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users make own viewer queue"
  ON public.viewer_queues FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users change own viewer queue"
  ON public.viewer_queues FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users see who is in own viewer queue"
  ON public.viewer_queue_entries FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- Who waits, in the order they play.
CREATE FUNCTION public.waiting_in_queue(p_user_id uuid)
RETURNS TABLE (id uuid, twitch_user_id text, name text, game_name text, games_played integer, place integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT e.id, e.twitch_user_id, e.name, e.game_name, e.games_played,
    (row_number() OVER (
      ORDER BY e.moved_up_at DESC NULLS LAST,
        (q.subs_first AND e.is_subscriber) DESC,
        CASE WHEN q.new_first THEN e.games_played ELSE 0 END,
        e.joined_at, e.id
    ))::integer AS place
  FROM public.viewer_queue_entries e
  JOIN public.viewer_queues q ON q.user_id = e.user_id
  WHERE e.user_id = p_user_id AND e.joined_at IS NOT NULL
  ORDER BY place
$$;
REVOKE ALL ON FUNCTION public.waiting_in_queue(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.waiting_in_queue(uuid) TO authenticated, service_role;

-- The functions below each lock the queue first, so two people never get the
-- last spot, and two presses on "Next" never take the same people.

-- Puts a viewer in the queue. `outcome`: joined, already, closed, full or
-- needs_name. `place` is there for the first two. Somebody who waits already
-- keeps their place, and can change their name in the game.
CREATE FUNCTION public.join_viewer_queue(p_user_id uuid, p_twitch_user_id text, p_name text, p_game_name text, p_is_subscriber boolean)
RETURNS TABLE (outcome text, place integer)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_queue public.viewer_queues;
  v_waits boolean;
  v_known text;
BEGIN
  SELECT * INTO v_queue FROM public.viewer_queues q WHERE q.user_id = p_user_id FOR UPDATE;
  SELECT e.joined_at IS NOT NULL, e.game_name INTO v_waits, v_known
    FROM public.viewer_queue_entries e WHERE e.user_id = p_user_id AND e.twitch_user_id = p_twitch_user_id;
  v_waits := coalesce(v_waits, false);

  IF v_queue.user_id IS NULL OR (NOT v_queue.is_open AND NOT v_waits) THEN
    RETURN QUERY SELECT 'closed'::text, NULL::integer;
    RETURN;
  END IF;
  IF v_queue.ask_game_name AND coalesce(p_game_name, v_known) IS NULL THEN
    RETURN QUERY SELECT 'needs_name'::text, NULL::integer;
    RETURN;
  END IF;
  IF NOT v_waits AND (SELECT count(*) FROM public.viewer_queue_entries e WHERE e.user_id = p_user_id AND e.joined_at IS NOT NULL) >= v_queue.max_waiting THEN
    RETURN QUERY SELECT 'full'::text, NULL::integer;
    RETURN;
  END IF;

  INSERT INTO public.viewer_queue_entries AS e (user_id, twitch_user_id, name, game_name, is_subscriber, joined_at)
  VALUES (p_user_id, p_twitch_user_id, p_name, p_game_name, p_is_subscriber, clock_timestamp())
  ON CONFLICT (user_id, twitch_user_id) DO UPDATE
    SET name = excluded.name,
        game_name = coalesce(excluded.game_name, e.game_name),
        is_subscriber = excluded.is_subscriber,
        joined_at = coalesce(e.joined_at, excluded.joined_at);

  RETURN QUERY
    SELECT CASE WHEN v_waits THEN 'already' ELSE 'joined' END, w.place
    FROM public.waiting_in_queue(p_user_id) w WHERE w.twitch_user_id = p_twitch_user_id;
END;
$$;

-- Takes a viewer out, also when they are playing. False when they weren't in it.
CREATE FUNCTION public.leave_viewer_queue(p_user_id uuid, p_twitch_user_id text)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_round integer;
BEGIN
  SELECT q.round INTO v_round FROM public.viewer_queues q WHERE q.user_id = p_user_id FOR UPDATE;
  UPDATE public.viewer_queue_entries e
    SET joined_at = NULL, moved_up_at = NULL, playing_round = NULL
    WHERE e.user_id = p_user_id AND e.twitch_user_id = p_twitch_user_id AND (e.joined_at IS NOT NULL OR e.playing_round = v_round);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- How often somebody played has to stay, or leaving would make them new again.
  DELETE FROM public.viewer_queue_entries e
    WHERE e.user_id = p_user_id AND e.twitch_user_id = p_twitch_user_id AND e.games_played = 0;
  RETURN true;
END;
$$;

-- Takes the next ones to play, and gives them. The ones who played are done
-- then. Nobody when nobody waits: whoever plays goes on playing.
-- `p_count`: null for how many the streamer set.
-- `p_key`: the same one again gives the same people.
-- `p_after_round`: the round the streamer was looking at, so a double press takes one group.
CREATE FUNCTION public.take_next_in_queue(p_user_id uuid, p_count integer DEFAULT NULL, p_key text DEFAULT NULL, p_after_round integer DEFAULT NULL)
RETURNS TABLE (name text, game_name text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_queue public.viewer_queues;
BEGIN
  SELECT * INTO v_queue FROM public.viewer_queues q WHERE q.user_id = p_user_id FOR UPDATE;
  IF v_queue.user_id IS NULL OR p_after_round <> v_queue.round THEN
    RETURN;
  END IF;

  IF p_key IS NULL OR p_key IS DISTINCT FROM v_queue.round_key THEN
    UPDATE public.viewer_queue_entries e
      SET joined_at = NULL, moved_up_at = NULL, playing_round = v_queue.round + 1, games_played = e.games_played + 1
      FROM public.waiting_in_queue(p_user_id) w
      WHERE e.id = w.id AND w.place <= coalesce(p_count, v_queue.players_per_game);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    v_queue.round := v_queue.round + 1;
    UPDATE public.viewer_queues q SET round = v_queue.round, round_at = now(), round_key = p_key WHERE q.user_id = p_user_id;
  END IF;

  RETURN QUERY
    SELECT e.name, e.game_name FROM public.viewer_queue_entries e
    WHERE e.user_id = p_user_id AND e.playing_round = v_queue.round
    ORDER BY lower(e.name), e.id;
END;
$$;

-- Closes and empties the queues nobody looks after any more: 30 minutes after
-- the stream ended (a stream that drops keeps its queue), or a day after one
-- was opened without a stream. Gives whose they were.
CREATE FUNCTION public.close_left_viewer_queues()
RETURNS SETOF uuid
LANGUAGE sql
SET search_path = ''
AS $$
  WITH left_behind AS (
    SELECT q.user_id
    FROM public.viewer_queues q
    LEFT JOIN public.integrations_twitch i ON i.user_id = q.user_id
    LEFT JOIN public.broadcaster_live_status l ON l.broadcaster_id = i.twitch_user_id
    WHERE (q.is_open OR EXISTS (SELECT 1 FROM public.viewer_queue_entries e WHERE e.user_id = q.user_id))
      AND l.is_live IS NOT TRUE
      AND (q.opened_at < now() - interval '24 hours'
        OR (l.stream_ended_at > q.opened_at AND l.stream_ended_at < now() - interval '30 minutes'))
    FOR UPDATE OF q SKIP LOCKED
  ), emptied AS (
    DELETE FROM public.viewer_queue_entries e USING left_behind b WHERE e.user_id = b.user_id
  )
  UPDATE public.viewer_queues q SET is_open = false FROM left_behind b WHERE q.user_id = b.user_id RETURNING q.user_id
$$;

-- For the bot, the engine and the dashboard's server, which checked who asks.
REVOKE ALL ON FUNCTION public.join_viewer_queue(uuid, text, text, text, boolean),
  public.leave_viewer_queue(uuid, text),
  public.take_next_in_queue(uuid, integer, text, integer),
  public.close_left_viewer_queues()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_viewer_queue(uuid, text, text, text, boolean),
  public.leave_viewer_queue(uuid, text),
  public.take_next_in_queue(uuid, integer, text, integer),
  public.close_left_viewer_queues()
  TO service_role;

-- !next and !setqueue are ready-made commands that are workflows (@repo/workflows, templates/ready-made.ts).
ALTER TABLE public.workflows
  DROP CONSTRAINT workflows_ready_made_check,
  ADD CONSTRAINT workflows_ready_made_check
    CHECK (ready_made IN ('settitle', 'setgame', 'cmd', 'uptime', 'title', 'game', 'followage', 'accountage', 'quote', 'addquote', 'removequote', 'timer', 'next', 'setqueue'));

RESET lock_timeout;
