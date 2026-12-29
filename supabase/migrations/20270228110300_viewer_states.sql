-- Viewer values: one value per viewer for a key the streamer defines, like
-- points per chatter. Written by workflow steps (state.viewer_*), read by
-- workflows, the Values dashboard and (later) widgets.
--
-- Why not user_states: that is one store per streamer with at most 200 keys,
-- and one key per viewer would use them up in a minute. Here the streamer
-- defines a handful of keys (at most 20) and each holds one row per viewer.
--
-- Viewer ids are Twitch user ids of other people, so rows untouched for a
-- year are purged, and the revoke path deletes them with the account.

-- ---------------------------------------------------------------------------
-- Definitions: the keys a streamer made, with their type and default.
-- ---------------------------------------------------------------------------

SET lock_timeout = '10s';

CREATE TABLE public.viewer_state_definitions (
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key                 text NOT NULL CHECK (key ~ '^[a-z0-9_]{1,64}$'),
  label               text NOT NULL DEFAULT '' CHECK (char_length(label) <= 60),
  value_type          text NOT NULL DEFAULT 'number' CHECK (value_type IN ('number', 'text', 'boolean')),
  -- What a viewer without a row reads as, and where Add starts from.
  default_value       jsonb NOT NULL DEFAULT '0' CHECK (octet_length(default_value::text) <= 4096),
  -- False: a number stops at 0 (viewer_states_stop_at_zero).
  allow_negative      boolean NOT NULL DEFAULT false,
  reset_policy        text NOT NULL DEFAULT 'never' CHECK (reset_policy IN ('never', 'stream')),
  -- Same crash guard as user_state_definitions: a reconnect within this many
  -- seconds of going offline is not a new stream.
  reset_grace_seconds integer NOT NULL DEFAULT 900 CHECK (reset_grace_seconds >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key),
  CONSTRAINT viewer_state_definitions_default_type CHECK (
    (value_type = 'number' AND jsonb_typeof(default_value) = 'number')
    OR (value_type = 'text' AND jsonb_typeof(default_value) = 'string')
    OR (value_type = 'boolean' AND jsonb_typeof(default_value) = 'boolean'))
);

COMMENT ON TABLE public.viewer_state_definitions IS
  'Viewer value keys a streamer made (points, favourite game). At most 20 per streamer.';

CREATE OR REPLACE TRIGGER viewer_state_definitions_row_cap
  BEFORE INSERT OR UPDATE OF user_id ON public.viewer_state_definitions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '20', 'key');

CREATE OR REPLACE TRIGGER viewer_state_definitions_updated_at
  BEFORE UPDATE ON public.viewer_state_definitions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.viewer_state_definitions ENABLE ROW LEVEL SECURITY;

-- Rights are spelled out, never left to the schema's defaults.
REVOKE ALL ON TABLE public.viewer_state_definitions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.viewer_state_definitions TO authenticated;
GRANT ALL ON TABLE public.viewer_state_definitions TO service_role;

CREATE POLICY "Users manage own viewer value keys"
  ON public.viewer_state_definitions FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Values: one row per (streamer, key, viewer). Deleting a key deletes its rows.
-- ---------------------------------------------------------------------------

CREATE TABLE public.viewer_states (
  user_id     uuid NOT NULL,
  key         text NOT NULL,
  viewer_id   text NOT NULL CHECK (viewer_id ~ '^\d{1,20}$'),
  -- Display name when it was last written, for leaderboards. Not kept in sync.
  viewer_name text CHECK (char_length(viewer_name) <= 50),
  value       jsonb NOT NULL CHECK (octet_length(value::text) <= 4096),
  -- Sort key for leaderboards; NULL for text values.
  num_value   numeric GENERATED ALWAYS AS (
                CASE WHEN jsonb_typeof(value) = 'number' THEN (value #>> '{}')::numeric END) STORED,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key, viewer_id),
  FOREIGN KEY (user_id, key) REFERENCES public.viewer_state_definitions (user_id, key) ON DELETE CASCADE
);

COMMENT ON TABLE public.viewer_states IS
  'Viewer values (viewer_state_definitions). Written through apply_viewer_state_op; rows untouched for a year are purged.';

CREATE INDEX viewer_states_top_idx ON public.viewer_states (user_id, key, num_value DESC NULLS LAST);
CREATE INDEX viewer_states_updated_at_idx ON public.viewer_states (updated_at);

-- New viewers per key are capped, so a workflow fed made-up ids can't grow the
-- table without end. An upsert fires a BEFORE INSERT trigger for a viewer who is
-- already there too, so that is checked first: they never hit the cap, and only a
-- new viewer pays for the count.
CREATE FUNCTION public.enforce_viewer_state_row_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.viewer_states
                 WHERE user_id = NEW.user_id AND key = NEW.key AND viewer_id = NEW.viewer_id)
     AND (SELECT count(*) FROM public.viewer_states
          WHERE user_id = NEW.user_id AND key = NEW.key) >= 10000 THEN
    RAISE EXCEPTION 'viewer limit reached for this value (10000)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_viewer_state_row_cap() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER viewer_states_row_cap
  BEFORE INSERT ON public.viewer_states
  FOR EACH ROW EXECUTE FUNCTION public.enforce_viewer_state_row_cap();

-- No updated_at trigger on purpose: apply_viewer_state_op sets it, and raising
-- values to 0 ("Can go below 0" switched off) must not put off the purge.

-- ---------------------------------------------------------------------------
-- "Can go below 0", as for channel values (20270228110000).
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.stop_viewer_state_at_zero()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Nested, so text is never read as a number.
  IF jsonb_typeof(NEW.value) = 'number' THEN
    IF (NEW.value #>> '{}')::numeric < 0 AND EXISTS (
      SELECT 1 FROM public.viewer_state_definitions d
      WHERE d.user_id = NEW.user_id AND d.key = NEW.key AND NOT d.allow_negative
    ) THEN
      NEW.value := '0';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stop_viewer_state_at_zero() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER viewer_states_stop_at_zero
  BEFORE INSERT OR UPDATE OF value ON public.viewer_states
  FOR EACH ROW EXECUTE FUNCTION public.stop_viewer_state_at_zero();

ALTER TABLE public.viewer_states ENABLE ROW LEVEL SECURITY;

-- Owners read their viewers' values. Every write goes through
-- apply_viewer_state_op on the server, which checks the key's type.
CREATE POLICY "Users read own viewer values"
  ON public.viewer_states FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

REVOKE ALL ON TABLE public.viewer_states FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.viewer_states TO authenticated;
GRANT ALL ON TABLE public.viewer_states TO service_role;

-- ---------------------------------------------------------------------------
-- apply_viewer_state_op: the one write path, like apply_user_state_op.
-- Ops: get, set, increment, toggle, delete. p_op_id makes a write happen once
-- (user_state_op_log, shared with channel values). Service role only.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.apply_viewer_state_op(
  p_user_id     uuid,
  p_key         text,
  p_viewer_id   text,
  p_op          text,
  p_value       jsonb DEFAULT NULL,
  p_viewer_name text DEFAULT NULL,
  p_op_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_def   public.viewer_state_definitions%ROWTYPE;
  v_row   public.viewer_states%ROWTYPE;
  v_value jsonb;
  v_first boolean;
BEGIN
  SELECT * INTO v_def FROM public.viewer_state_definitions
  WHERE user_id = p_user_id AND key = p_key;
  IF v_def.user_id IS NULL THEN
    RAISE EXCEPTION 'no viewer value %', p_key USING ERRCODE = 'no_data_found';
  END IF;

  IF p_op_id IS NOT NULL AND p_op <> 'get' THEN
    INSERT INTO public.user_state_op_log (op_id, user_id)
    VALUES (p_op_id, p_user_id)
    ON CONFLICT (op_id) DO NOTHING
    RETURNING true INTO v_first;
    IF v_first IS NULL THEN
      p_op := 'get';
    END IF;
  END IF;

  IF p_op = 'get' THEN
    SELECT * INTO v_row FROM public.viewer_states
    WHERE user_id = p_user_id AND key = p_key AND viewer_id = p_viewer_id;
    RETURN jsonb_build_object(
      'key', p_key, 'viewer_id', p_viewer_id,
      'viewer_name', v_row.viewer_name,
      'value', COALESCE(v_row.value, v_def.default_value),
      'exists', v_row.user_id IS NOT NULL,
      'updated_at', v_row.updated_at);

  ELSIF p_op = 'set' THEN
    IF p_value IS NULL THEN
      RAISE EXCEPTION 'set requires a value' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_def.value_type = 'number' AND jsonb_typeof(p_value) <> 'number' THEN
      RAISE EXCEPTION 'viewer value % takes a number', p_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_def.value_type = 'boolean' AND jsonb_typeof(p_value) <> 'boolean' THEN
      RAISE EXCEPTION 'viewer value % takes a yes or no', p_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_value := CASE WHEN v_def.value_type = 'text' THEN to_jsonb(p_value #>> '{}') ELSE p_value END;
    INSERT INTO public.viewer_states AS s (user_id, key, viewer_id, viewer_name, value)
    VALUES (p_user_id, p_key, p_viewer_id, p_viewer_name, v_value)
    ON CONFLICT (user_id, key, viewer_id) DO UPDATE
      SET value = EXCLUDED.value,
          viewer_name = COALESCE(EXCLUDED.viewer_name, s.viewer_name),
          updated_at = now()
    RETURNING * INTO v_row;

  ELSIF p_op = 'increment' THEN
    IF p_value IS NULL OR jsonb_typeof(p_value) <> 'number' THEN
      RAISE EXCEPTION 'increment requires a numeric operand' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_def.value_type <> 'number' THEN
      RAISE EXCEPTION 'viewer value % is not a number', p_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- A new viewer starts from the default. An existing row is locked by the
    -- upsert, so two increments at once both count.
    INSERT INTO public.viewer_states AS s (user_id, key, viewer_id, viewer_name, value)
    VALUES (p_user_id, p_key, p_viewer_id, p_viewer_name,
            to_jsonb((v_def.default_value #>> '{}')::numeric + (p_value #>> '{}')::numeric))
    ON CONFLICT (user_id, key, viewer_id) DO UPDATE
      SET value = to_jsonb((s.value #>> '{}')::numeric + (p_value #>> '{}')::numeric),
          viewer_name = COALESCE(EXCLUDED.viewer_name, s.viewer_name),
          updated_at = now()
    RETURNING * INTO v_row;

  ELSIF p_op = 'toggle' THEN
    IF v_def.value_type <> 'boolean' THEN
      RAISE EXCEPTION 'viewer value % is not a yes or no', p_key USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Yes becomes No and back; a new viewer starts from the default.
    INSERT INTO public.viewer_states AS s (user_id, key, viewer_id, viewer_name, value)
    VALUES (p_user_id, p_key, p_viewer_id, p_viewer_name, to_jsonb(NOT v_def.default_value::boolean))
    ON CONFLICT (user_id, key, viewer_id) DO UPDATE
      SET value = to_jsonb(NOT s.value::boolean),
          viewer_name = COALESCE(EXCLUDED.viewer_name, s.viewer_name),
          updated_at = now()
    RETURNING * INTO v_row;

  ELSIF p_op = 'delete' THEN
    DELETE FROM public.viewer_states
    WHERE user_id = p_user_id AND key = p_key AND viewer_id = p_viewer_id;
    RETURN jsonb_build_object(
      'key', p_key, 'viewer_id', p_viewer_id, 'viewer_name', NULL,
      'value', v_def.default_value, 'exists', false, 'updated_at', now());

  ELSE
    RAISE EXCEPTION 'unknown op %', p_op USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN jsonb_build_object(
    'key', v_row.key, 'viewer_id', v_row.viewer_id, 'viewer_name', v_row.viewer_name,
    'value', v_row.value, 'exists', true, 'updated_at', v_row.updated_at);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_viewer_state_op(uuid, text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_viewer_state_op(uuid, text, text, text, jsonb, text, text) TO service_role;

-- Leaderboard: highest numbers first; ties go to whoever got there first.
-- Security invoker, so an owner calling it sees only their own rows.
CREATE FUNCTION public.top_viewer_states(p_user_id uuid, p_key text, p_limit integer DEFAULT 10)
RETURNS TABLE (viewer_id text, viewer_name text, value numeric)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT s.viewer_id, s.viewer_name, s.num_value
  FROM public.viewer_states s
  WHERE s.user_id = p_user_id AND s.key = p_key AND s.num_value IS NOT NULL
  ORDER BY s.num_value DESC, s.updated_at ASC
  LIMIT least(greatest(p_limit, 1), 100);
$$;

REVOKE ALL ON FUNCTION public.top_viewer_states(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.top_viewer_states(uuid, text, integer) TO authenticated, service_role;

-- Retention: viewer ids are other people's data; a value nobody touched for a
-- year goes. Run daily by the workflow engine's maintenance queue.
CREATE FUNCTION public.purge_stale_viewer_states(p_older_than interval DEFAULT interval '365 days')
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.viewer_states WHERE updated_at < now() - p_older_than;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_stale_viewer_states(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_stale_viewer_states(interval) TO service_role;

-- ---------------------------------------------------------------------------
-- reset_stream_states also clears viewer values whose key resets per stream,
-- with the same crash guard. The rows go (everyone reads the default again);
-- only user_states changes are returned for the callers to push.
-- Unchanged otherwise from 20260813120000_user_state_ops.sql.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reset_stream_states(p_user_id uuid)
RETURNS SETOF jsonb
LANGUAGE plpgsql
SET search_path = 'public'
AS $$
DECLARE
  v_ended_at timestamptz;
BEGIN
  SELECT (value #>> '{}')::timestamptz INTO v_ended_at
  FROM public.user_states
  WHERE user_id = p_user_id AND key = 'sys.stream_ended_at';

  DELETE FROM public.viewer_states s
  USING public.viewer_state_definitions d
  WHERE d.user_id = s.user_id AND d.key = s.key
    AND s.user_id = p_user_id
    AND d.reset_policy = 'stream'
    AND (v_ended_at IS NULL
         OR d.reset_grace_seconds = 0
         OR now() - v_ended_at >= make_interval(secs => d.reset_grace_seconds));

  RETURN QUERY
  UPDATE public.user_states s
  SET value = d.reset_value, updated_at = now()
  FROM public.user_state_definitions d
  WHERE d.user_id = s.user_id AND d.key = s.key
    AND s.user_id = p_user_id
    AND d.reset_policy = 'stream'
    AND (v_ended_at IS NULL
         OR d.reset_grace_seconds = 0
         OR now() - v_ended_at >= make_interval(secs => d.reset_grace_seconds))
    AND s.value IS DISTINCT FROM d.reset_value
  RETURNING jsonb_build_object(
    'key', s.key, 'value', s.value, 'updated_at', s.updated_at);
END;
$$;

-- ---------------------------------------------------------------------------
-- Deleting an account goes table by table: add the viewer tables. Same body as
-- 20270228104200_discord_ticket_form_owner.sql otherwise.
-- ---------------------------------------------------------------------------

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
