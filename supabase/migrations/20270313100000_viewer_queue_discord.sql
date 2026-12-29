-- The viewer queue in Discord (20270312100000 made it for Twitch chat): people
-- also join with a button or /join there. Whoever connected their Twitch and
-- Discord accounts is one person in it.

SET lock_timeout = '10s';

ALTER TABLE public.viewer_queue_entries
  ALTER COLUMN twitch_user_id DROP NOT NULL,
  -- Only for who joined in Discord, and the server they did that in.
  ADD COLUMN discord_user_id text CHECK (discord_user_id ~ '^\d{1,20}$'),
  ADD COLUMN guild_id text REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  -- The last round the bot told them about in a private message.
  ADD COLUMN discord_told_round integer,
  ADD CONSTRAINT viewer_queue_entries_somebody CHECK (twitch_user_id IS NOT NULL OR discord_user_id IS NOT NULL),
  ADD CONSTRAINT viewer_queue_entries_discord CHECK ((discord_user_id IS NULL) = (guild_id IS NULL)),
  ADD CONSTRAINT viewer_queue_entries_user_id_discord_user_id_key UNIQUE (user_id, discord_user_id);

CREATE INDEX viewer_queue_entries_guild_id_idx ON public.viewer_queue_entries (guild_id) WHERE guild_id IS NOT NULL;
CREATE INDEX viewer_queue_entries_discord_user_id_idx ON public.viewer_queue_entries (discord_user_id) WHERE discord_user_id IS NOT NULL;

-- The message with the Join and Leave buttons -----------------------------------------

CREATE TABLE public.discord_queue_cards (
  guild_id    text PRIMARY KEY REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  channel_id  text NOT NULL CHECK (channel_id ~ '^\d{1,20}$'),
  message_id  text NOT NULL CHECK (message_id ~ '^\d{1,20}$'),
  -- `updated_at` of the queue it shows. Another one there: it has to be drawn again.
  shows       timestamptz,
  -- Not before then: Discord takes only so many edits.
  draw_after  timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.discord_queue_cards IS
  'Where the message with the Join button of the viewer queue is, at most one per Discord server.';

ALTER TABLE public.discord_queue_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.discord_queue_cards FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.discord_queue_cards TO service_role;

-- Somebody came, went or was moved: the queue itself counts as changed.
CREATE FUNCTION public.note_viewer_queue_changed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.viewer_queues q SET updated_at = now() WHERE q.user_id IN (SELECT c.user_id FROM changed c);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.note_viewer_queue_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER viewer_queue_entries_added
  AFTER INSERT ON public.viewer_queue_entries REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION public.note_viewer_queue_changed();
CREATE TRIGGER viewer_queue_entries_changed
  AFTER UPDATE ON public.viewer_queue_entries REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION public.note_viewer_queue_changed();
CREATE TRIGGER viewer_queue_entries_gone
  AFTER DELETE ON public.viewer_queue_entries REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION public.note_viewer_queue_changed();

-- Cards that show an old queue, each at most every 10 seconds. One that isn't
-- finished (`shows` stays the old one) comes back.
CREATE FUNCTION public.claim_discord_queue_cards(p_limit integer DEFAULT 50)
RETURNS TABLE (guild_id text, user_id uuid, channel_id text, message_id text)
LANGUAGE sql
SET search_path = ''
AS $$
  WITH old AS (
    SELECT c.guild_id, s.user_id
    FROM public.discord_queue_cards c
    JOIN public.discord_servers s ON s.guild_id = c.guild_id AND s.removed_at IS NULL
    JOIN public.viewer_queues q ON q.user_id = s.user_id
    WHERE c.shows IS DISTINCT FROM q.updated_at AND c.draw_after <= now()
    ORDER BY c.draw_after
    LIMIT p_limit
    FOR UPDATE OF c SKIP LOCKED
  )
  UPDATE public.discord_queue_cards c SET draw_after = now() + interval '10 seconds'
  FROM old WHERE c.guild_id = old.guild_id
  RETURNING c.guild_id, old.user_id, c.channel_id, c.message_id
$$;

-- People who joined in Discord, whose turn it is and who weren't told. Told
-- once: whoever takes them here has to do it.
CREATE FUNCTION public.claim_discord_queue_turns()
RETURNS TABLE (user_id uuid, guild_id text, discord_user_id text)
LANGUAGE sql
SET search_path = ''
AS $$
  WITH untold AS (
    SELECT e.id, q.round
    FROM public.viewer_queues q
    JOIN public.viewer_queue_entries e ON e.user_id = q.user_id AND e.playing_round = q.round
    WHERE q.round_at > now() - interval '5 minutes' AND e.discord_user_id IS NOT NULL
      AND e.discord_told_round IS DISTINCT FROM q.round
    FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE public.viewer_queue_entries e SET discord_told_round = untold.round
  FROM untold WHERE e.id = untold.id
  RETURNING e.user_id, e.guild_id, e.discord_user_id
$$;

REVOKE ALL ON FUNCTION public.claim_discord_queue_cards(integer), public.claim_discord_queue_turns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_discord_queue_cards(integer), public.claim_discord_queue_turns() TO service_role;

-- One person on two platforms -----------------------------------------------------------

-- Somebody connected their Twitch and Discord accounts while they are in a
-- queue: with two places, the first one is theirs.
CREATE FUNCTION public.join_linked_queue_places()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_place public.viewer_queue_entries;
BEGIN
  FOR v_user_id IN
    SELECT e.user_id FROM public.viewer_queue_entries e
    WHERE e.discord_user_id = NEW.discord_user_id AND e.twitch_user_id IS NULL ORDER BY e.user_id
  LOOP
    PERFORM 1 FROM public.viewer_queues q WHERE q.user_id = v_user_id FOR UPDATE;
    SELECT * INTO v_place FROM public.viewer_queue_entries e
      WHERE e.user_id = v_user_id AND e.discord_user_id = NEW.discord_user_id AND e.twitch_user_id IS NULL;
    CONTINUE WHEN v_place.id IS NULL;

    IF EXISTS (SELECT 1 FROM public.viewer_queue_entries e WHERE e.user_id = v_user_id AND e.twitch_user_id = NEW.twitch_user_id) THEN
      DELETE FROM public.viewer_queue_entries e WHERE e.id = v_place.id;
      UPDATE public.viewer_queue_entries e
        SET discord_user_id = v_place.discord_user_id,
            guild_id = v_place.guild_id,
            discord_told_round = v_place.discord_told_round,
            game_name = coalesce(e.game_name, v_place.game_name),
            joined_at = least(e.joined_at, v_place.joined_at),
            moved_up_at = greatest(e.moved_up_at, v_place.moved_up_at),
            playing_round = greatest(e.playing_round, v_place.playing_round),
            games_played = e.games_played + v_place.games_played
        WHERE e.user_id = v_user_id AND e.twitch_user_id = NEW.twitch_user_id;
    ELSE
      UPDATE public.viewer_queue_entries e
        SET twitch_user_id = NEW.twitch_user_id, name = coalesce(nullif(left(NEW.twitch_display_name, 100), ''), e.name)
        WHERE e.id = v_place.id;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.join_linked_queue_places() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER discord_viewer_links_join_queue_places
  AFTER INSERT OR UPDATE OF twitch_user_id ON public.discord_viewer_links
  FOR EACH ROW EXECUTE FUNCTION public.join_linked_queue_places();

-- Who an account is in this queue, also when they joined with their other one.
CREATE FUNCTION public.find_in_viewer_queue(p_user_id uuid, p_twitch_user_id text, p_discord_user_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH accounts AS (
    SELECT
      coalesce(p_twitch_user_id, (SELECT l.twitch_user_id FROM public.discord_viewer_links l WHERE l.discord_user_id = p_discord_user_id)) AS twitch,
      coalesce(p_discord_user_id, (SELECT l.discord_user_id FROM public.discord_viewer_links l WHERE l.twitch_user_id = p_twitch_user_id)) AS discord
  )
  SELECT e.id FROM public.viewer_queue_entries e, accounts a
  WHERE e.user_id = p_user_id AND (e.twitch_user_id = a.twitch OR e.discord_user_id = a.discord)
  ORDER BY e.twitch_user_id IS NOT DISTINCT FROM a.twitch DESC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.find_in_viewer_queue(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_in_viewer_queue(uuid, text, text) TO service_role;

-- With their Discord account, for who joined there.
DROP FUNCTION public.waiting_in_queue(uuid);
CREATE FUNCTION public.waiting_in_queue(p_user_id uuid)
RETURNS TABLE (id uuid, twitch_user_id text, discord_user_id text, name text, game_name text, games_played integer, place integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT e.id, e.twitch_user_id, e.discord_user_id, e.name, e.game_name, e.games_played,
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

-- The same as before, and with a Discord account and the server they are in.
-- The new ones have a default: a bot that is still the old one leaves them out.
-- In Discord, `p_is_subscriber` null is "we don't know", and somebody who
-- connected Twitch has their name of there.
DROP FUNCTION public.join_viewer_queue(uuid, text, text, text, boolean);
CREATE FUNCTION public.join_viewer_queue(
  p_user_id uuid, p_twitch_user_id text, p_name text, p_game_name text, p_is_subscriber boolean,
  p_discord_user_id text DEFAULT NULL, p_guild_id text DEFAULT NULL
)
RETURNS TABLE (outcome text, place integer)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_queue public.viewer_queues;
  v_entry public.viewer_queue_entries;
  v_waits boolean;
  v_twitch text := p_twitch_user_id;
  v_name text := p_name;
BEGIN
  SELECT * INTO v_queue FROM public.viewer_queues q WHERE q.user_id = p_user_id FOR UPDATE;
  IF v_queue.user_id IS NULL THEN
    RETURN QUERY SELECT 'closed'::text, NULL::integer;
    RETURN;
  END IF;

  IF p_twitch_user_id IS NULL THEN
    SELECT l.twitch_user_id, coalesce(nullif(l.twitch_display_name, ''), p_name) INTO v_twitch, v_name
      FROM public.discord_viewer_links l WHERE l.discord_user_id = p_discord_user_id;
    v_name := coalesce(v_name, p_name);
  END IF;
  SELECT * INTO v_entry FROM public.viewer_queue_entries e WHERE e.id = public.find_in_viewer_queue(p_user_id, p_twitch_user_id, p_discord_user_id);
  v_waits := v_entry.joined_at IS NOT NULL;

  IF NOT v_queue.is_open AND NOT v_waits THEN
    RETURN QUERY SELECT 'closed'::text, NULL::integer;
    RETURN;
  END IF;
  IF v_queue.ask_game_name AND coalesce(p_game_name, v_entry.game_name) IS NULL THEN
    RETURN QUERY SELECT 'needs_name'::text, NULL::integer;
    RETURN;
  END IF;
  IF NOT v_waits AND (SELECT count(*) FROM public.viewer_queue_entries e WHERE e.user_id = p_user_id AND e.joined_at IS NOT NULL) >= v_queue.max_waiting THEN
    RETURN QUERY SELECT 'full'::text, NULL::integer;
    RETURN;
  END IF;

  IF v_entry.id IS NULL THEN
    INSERT INTO public.viewer_queue_entries AS e (user_id, twitch_user_id, discord_user_id, guild_id, name, game_name, is_subscriber, joined_at)
    VALUES (p_user_id, v_twitch, p_discord_user_id, p_guild_id, v_name, p_game_name, coalesce(p_is_subscriber, false), clock_timestamp())
    RETURNING * INTO v_entry;
  ELSE
    -- A Discord account they connected to another Twitch account before.
    UPDATE public.viewer_queue_entries e SET discord_user_id = NULL, guild_id = NULL
      WHERE e.user_id = p_user_id AND e.discord_user_id = p_discord_user_id AND e.id <> v_entry.id;
    UPDATE public.viewer_queue_entries e
      SET twitch_user_id = coalesce(v_twitch, e.twitch_user_id),
          discord_user_id = coalesce(p_discord_user_id, e.discord_user_id),
          guild_id = coalesce(p_guild_id, e.guild_id),
          name = v_name,
          game_name = coalesce(p_game_name, e.game_name),
          is_subscriber = coalesce(p_is_subscriber, e.is_subscriber),
          joined_at = coalesce(e.joined_at, clock_timestamp())
      WHERE e.id = v_entry.id;
  END IF;

  RETURN QUERY
    SELECT CASE WHEN v_waits THEN 'already' ELSE 'joined' END, w.place
    FROM public.waiting_in_queue(p_user_id) w WHERE w.id = v_entry.id;
END;
$$;

-- Takes somebody out, by one of their accounts or, from the dashboard, by their entry.
DROP FUNCTION public.leave_viewer_queue(uuid, text);
CREATE FUNCTION public.leave_viewer_queue(p_user_id uuid, p_twitch_user_id text DEFAULT NULL, p_discord_user_id text DEFAULT NULL, p_entry_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_round integer;
  v_id uuid;
BEGIN
  SELECT q.round INTO v_round FROM public.viewer_queues q WHERE q.user_id = p_user_id FOR UPDATE;
  v_id := coalesce(p_entry_id, public.find_in_viewer_queue(p_user_id, p_twitch_user_id, p_discord_user_id));
  UPDATE public.viewer_queue_entries e
    SET joined_at = NULL, moved_up_at = NULL, playing_round = NULL
    WHERE e.user_id = p_user_id AND e.id = v_id AND (e.joined_at IS NOT NULL OR e.playing_round = v_round);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- How often somebody played has to stay, or leaving would make them new again.
  DELETE FROM public.viewer_queue_entries e WHERE e.id = v_id AND e.games_played = 0;
  RETURN true;
END;
$$;

-- As before, and says who of them is on Twitch.
DROP FUNCTION public.take_next_in_queue(uuid, integer, text, integer);
CREATE FUNCTION public.take_next_in_queue(p_user_id uuid, p_count integer DEFAULT NULL, p_key text DEFAULT NULL, p_after_round integer DEFAULT NULL)
RETURNS TABLE (name text, game_name text, twitch_user_id text)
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
    SELECT e.name, e.game_name, e.twitch_user_id FROM public.viewer_queue_entries e
    WHERE e.user_id = p_user_id AND e.playing_round = v_queue.round
    ORDER BY lower(e.name), e.id;
END;
$$;

REVOKE ALL ON FUNCTION public.join_viewer_queue(uuid, text, text, text, boolean, text, text),
  public.leave_viewer_queue(uuid, text, text, uuid),
  public.take_next_in_queue(uuid, integer, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_viewer_queue(uuid, text, text, text, boolean, text, text),
  public.leave_viewer_queue(uuid, text, text, uuid),
  public.take_next_in_queue(uuid, integer, text, integer)
  TO service_role;

-- Somebody who deletes their account also leaves every queue. The rest of this
-- function is as it was (20270228110300).
CREATE OR REPLACE FUNCTION public.delete_user_data_by_user_id(p_user_id uuid, p_reason text DEFAULT 'requested'::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_twitch_user_id text;
  v_discord_ids text[];
  v_guild_id text;
BEGIN
  -- Their Discord servers with everything in them. First of all: a server's
  -- row holds on to the sign-in account, also when the profile is gone already.
  FOR v_guild_id IN
    SELECT s.guild_id FROM public.discord_servers s WHERE s.user_id = p_user_id ORDER BY s.guild_id
  LOOP
    -- Another account can have taken it over since that list: the lock of
    -- link_discord_server() first, then whose it is now.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('discord_server:' || v_guild_id, 0));
    IF EXISTS (SELECT 1 FROM public.discord_servers s WHERE s.guild_id = v_guild_id AND s.user_id = p_user_id) THEN
      PERFORM public.delete_discord_server_data(v_guild_id);
    END IF;
  END LOOP;

  SELECT id INTO v_user_id
  FROM public.users
  WHERE id = p_user_id;

  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Read the Twitch and Discord ids before the integration rows go.
  SELECT twitch_user_id INTO v_twitch_user_id
  FROM public.integrations_twitch
  WHERE user_id = v_user_id;

  v_discord_ids := public.discord_accounts_of_user(v_user_id);

  PERFORM public.emit_platform_event(
    'user.deleted', v_user_id, p_actor_user_id,
    public.platform_event_identity(v_user_id) || jsonb_build_object(
      'reason', CASE WHEN p_reason IN ('requested', 'twitch_revoked', 'admin', 'inactive') THEN p_reason ELSE 'requested' END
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
  IF cardinality(v_discord_ids) > 0 THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
    WHERE event_type LIKE 'message.%'
      AND payload->>'discord_user_id' = ANY (v_discord_ids)
      AND NOT (payload ? 'text_purged');
  END IF;

  -- Feedback and ticket events: the text they wrote goes too. A ticket they
  -- opened as the other Discord account only names that one.
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['title', 'description', 'subject', 'contact', 'comment'])
  WHERE (subject_user_id = v_user_id OR payload->>'discord_user_id' = ANY (v_discord_ids))
    AND payload ?| ARRAY['title', 'description', 'subject', 'contact', 'comment'];

  -- A renamed ticket: 'from' and 'to' hold its old and new subject. Other
  -- ticket updates keep theirs (a priority, a category name).
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['from', 'to'])
  WHERE (subject_user_id = v_user_id OR payload->>'discord_user_id' = ANY (v_discord_ids))
    AND event_type = 'ticket.updated'
    AND payload->>'change' = 'renamed'
    AND payload ?| ARRAY['from', 'to'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymised, not deleted.
  IF cardinality(v_discord_ids) > 0 THEN
    PERFORM public.anonymise_discord_tickets(v_discord_ids);
  END IF;

  -- Discord community data (F21). These tables are keyed by the Discord id
  -- with no foreign key to the account, so nothing cascades to them.
  -- Members without a StreamWizard account are handled by the bot.
  IF cardinality(v_discord_ids) > 0 THEN
    DELETE FROM public.discord_daily_activity WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_sessions WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_guild_members WHERE user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = ANY (v_discord_ids);
    DELETE FROM public.discord_voice_rename_blocks WHERE discord_user_id = ANY (v_discord_ids);
    -- Blocks they placed on other members stay, without their name.
    UPDATE public.discord_voice_rename_blocks
    SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
    WHERE blocked_by_discord_user_id = ANY (v_discord_ids);
    -- A voice channel of theirs that is still open: the bot needs the row to
    -- delete the channel once it is empty. The channel's own id stands in for
    -- the owner. Nobody has that id, so whoever is in there can claim it.
    UPDATE public.discord_voice_channels SET owner_discord_user_id = channel_id
    WHERE owner_discord_user_id = ANY (v_discord_ids);
    -- And the lists of whom other owners keep out.
    UPDATE public.discord_voice_channels
    SET banned_user_ids = ARRAY(SELECT id FROM unnest(banned_user_ids) id WHERE id <> ALL (v_discord_ids))
    WHERE banned_user_ids && v_discord_ids;
    UPDATE public.discord_voice_owner_prefs
    SET banned_user_ids = ARRAY(SELECT id FROM unnest(banned_user_ids) id WHERE id <> ALL (v_discord_ids))
    WHERE banned_user_ids && v_discord_ids;
    -- Settings changes they made stay in the audit trail, without their Discord id.
    UPDATE public.discord_settings_audit
    SET changed_by_discord_id = NULL
    WHERE changed_by_discord_id = ANY (v_discord_ids);
  END IF;

  -- What they are in other streamers' servers. Their links go, and the roles we
  -- gave them are taken back: those grants keep the Discord id until the role
  -- is off, and are deleted 7 days later.
  PERFORM public.unlink_discord_viewer(p_discord_user_id => id) FROM unnest(v_discord_ids) id;
  PERFORM public.end_discord_role_grants(p_discord_user_id => id) FROM unnest(v_discord_ids) id;
  IF v_twitch_user_id IS NOT NULL THEN
    PERFORM public.unlink_discord_viewer(p_twitch_user_id => v_twitch_user_id);
    PERFORM public.end_discord_role_grants(p_twitch_user_id => v_twitch_user_id);
  END IF;
  DELETE FROM public.discord_role_grants
  WHERE state = 'done' AND (discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id);
  UPDATE public.discord_role_grants SET twitch_user_id = NULL
  WHERE twitch_user_id IS NOT NULL
    AND (discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id);
  DELETE FROM public.discord_role_marks WHERE discord_user_id = ANY (v_discord_ids);
  DELETE FROM public.viewer_queue_entries WHERE discord_user_id = ANY (v_discord_ids) OR twitch_user_id = v_twitch_user_id;
  -- Joins stay as a count, and invite links stay without who made them.
  UPDATE public.discord_invite_joins SET discord_user_id = NULL WHERE discord_user_id = ANY (v_discord_ids);
  UPDATE public.discord_invite_links SET inviter_discord_user_id = NULL
  WHERE inviter_discord_user_id = ANY (v_discord_ids);
  -- A server of another account that they added the bot to: with nobody left to
  -- check for Manage Server it has lost its access, and stops. Its owner adds
  -- the bot again to go on.
  UPDATE public.discord_servers
  SET added_by_discord_user_id = NULL, access_lost_at = COALESCE(access_lost_at, now())
  WHERE added_by_discord_user_id = ANY (v_discord_ids);

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  -- Rows that hang on the Twitch channel. An account without a Twitch link has none.
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.pending_clips WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.stream_events WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = v_twitch_user_id;
    DELETE FROM public.commands WHERE channel_id = v_twitch_user_id;
  END IF;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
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
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.vods WHERE broadcaster_id = v_twitch_user_id;
  END IF;
  -- One statement, so a folder and its subfolders go together.
  DELETE FROM public.clip_folders WHERE user_id = v_user_id;
  -- Media library. The files themselves are deleted before this runs.
  DELETE FROM public.user_assets WHERE user_id = v_user_id;
  DELETE FROM public.user_storage_usage WHERE user_id = v_user_id;
  DELETE FROM public.testimonials WHERE user_id = v_user_id;
  DELETE FROM public.feedback WHERE user_id = v_user_id;
  IF v_twitch_user_id IS NOT NULL THEN
    DELETE FROM public.system_events WHERE broadcaster_id = v_twitch_user_id;
  END IF;
  DELETE FROM public.irl_geo_track WHERE user_id = v_user_id;
  -- Their sessions and output keys go with the stream keys (ON DELETE CASCADE).
  DELETE FROM public.ingest_stream_keys WHERE user_id = v_user_id;
  -- Their sessions go with the plugin instances (ON DELETE CASCADE).
  DELETE FROM public.obs_plugin_instances WHERE user_id = v_user_id;
  DELETE FROM public.viewer_states WHERE user_id = v_user_id;
  DELETE FROM public.viewer_state_definitions WHERE user_id = v_user_id;
  DELETE FROM public.user_state_definitions WHERE user_id = v_user_id;
  DELETE FROM public.user_states WHERE user_id = v_user_id;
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

RESET lock_timeout;
