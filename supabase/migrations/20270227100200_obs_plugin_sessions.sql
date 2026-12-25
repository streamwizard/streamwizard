-- StreamWizard Live: the credentials and sessions of the OBS plugin, which
-- plays the phone's stream in OBS.
--
-- obs_plugin_instances: one row per OBS that may run the plugin, the unit of
-- revocation. The plugin holds a long-lived plugin token; only its SHA-256 is
-- stored. kind 'cloud' is a cloud OBS instance (obs_instances), kind 'home' a
-- streamer's own OBS.
--
-- plugin_sessions: one row per session the plugin opens with its token. Shaped
-- like live_sessions (20270227100100): the ingest node looks a session up by
-- wire id and gets the same secret back, so both ends derive the same keys. The
-- secret is stored encrypted with the token keyring (@repo/supabase/crypto).
--
-- A session is over once it expires, is ended by the plugin, or is revoked: by a
-- newer session of the same instance, because the instance was revoked or got
-- another token or owner, or because its ingest node was deleted (the triggers
-- below).
--
-- Deleting an account's data (delete_user_data_by_user_id) also removes its
-- plugin instances, and with them their sessions.

SET lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.obs_plugin_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  -- Home: the computer's name, from the plugin. Cloud: fixed.
  name text NOT NULL,
  -- Cloud only: the cloud OBS instance this token belongs to (the foreign key
  -- is below).
  obs_instance_id uuid,
  -- SHA-256 of the plugin token, 64 lowercase hex characters.
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Moved by every session the token opens.
  last_used_at timestamptz,
  last_ip inet,
  plugin_version text,
  os text,
  -- Set: over for good.
  revoked_at timestamptz,
  CONSTRAINT obs_plugin_instances_token_hash_key UNIQUE (token_hash),
  CONSTRAINT obs_plugin_instances_obs_instance_id_key UNIQUE (obs_instance_id),
  CONSTRAINT obs_plugin_instances_kind_check CHECK (kind IN ('home', 'cloud')),
  CONSTRAINT obs_plugin_instances_kind_instance_check CHECK ((kind = 'cloud') = (obs_instance_id IS NOT NULL)),
  CONSTRAINT obs_plugin_instances_name_check CHECK (char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT obs_plugin_instances_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT obs_plugin_instances_plugin_version_check CHECK (char_length(plugin_version) <= 64),
  CONSTRAINT obs_plugin_instances_os_check CHECK (char_length(os) <= 64)
);

-- Deleting a cloud OBS instance deletes its plugin instance and, through it, the
-- sessions. The foreign key includes user_id: a cloud row can only have its OBS
-- instance's owner, because a session gets that owner's output keys. It needs
-- the unique index; "id" alone is already unique, so that adds no rule to
-- obs_instances. Not concurrently: one row per cloud OBS.
--
-- After the table, which locks auth.users: an account deletion takes auth.users
-- and obs_instances in that order, so it and this migration can't wait for each
-- other.
CREATE UNIQUE INDEX IF NOT EXISTS obs_instances_id_user_id_key ON public.obs_instances (id, user_id);
ALTER TABLE public.obs_plugin_instances
  DROP CONSTRAINT IF EXISTS obs_plugin_instances_obs_instance_owner_fkey,
  ADD CONSTRAINT obs_plugin_instances_obs_instance_owner_fkey FOREIGN KEY (obs_instance_id, user_id)
    REFERENCES public.obs_instances (id, user_id) ON UPDATE CASCADE ON DELETE CASCADE;

COMMENT ON TABLE public.obs_plugin_instances IS
  'Every OBS that may run the StreamWizard plugin, with the hash of its token. Service role only.';

-- Backs the user foreign key (account deletes).
CREATE INDEX IF NOT EXISTS obs_plugin_instances_user_id_idx ON public.obs_plugin_instances (user_id);

-- Service role only: RLS on, no policies, no grants to anon or authenticated.
ALTER TABLE public.obs_plugin_instances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.obs_plugin_instances FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.obs_plugin_instances TO service_role;

CREATE TABLE IF NOT EXISTS public.plugin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The 64-bit session id on the wire, as 16 lowercase hex characters.
  wire_id text NOT NULL,
  instance_id uuid NOT NULL REFERENCES public.obs_plugin_instances (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL,
  secret_iv text NOT NULL,
  secret_tag text NOT NULL,
  protocol_version smallint NOT NULL,
  -- The database clock: a restarted ingest node refuses sessions created before
  -- it started.
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  ended_at timestamptz,
  revoked_at timestamptz,
  created_ip inet,
  -- As in live_sessions: the node rest-api sent the plugin to. null: any node.
  node_id uuid REFERENCES public.ingest_nodes (id) ON DELETE SET NULL,
  -- The plugin's build, "x.y.z". null: it stated none.
  client_build text,
  CONSTRAINT plugin_sessions_wire_id_key UNIQUE (wire_id),
  CONSTRAINT plugin_sessions_wire_id_check CHECK (wire_id ~ '^[0-9a-f]{16}$' AND wire_id <> '0000000000000000'),
  CONSTRAINT plugin_sessions_protocol_version_check CHECK (protocol_version >= 1),
  CONSTRAINT plugin_sessions_expires_at_check CHECK (expires_at > created_at),
  CONSTRAINT plugin_sessions_client_build_check CHECK (char_length(client_build) <= 64)
);

COMMENT ON TABLE public.plugin_sessions IS
  'Sessions of the StreamWizard OBS plugin, with their encrypted secrets. Service role only.';

-- Backs the instance foreign key and "revoke this instance's open sessions".
CREATE INDEX IF NOT EXISTS plugin_sessions_instance_id_idx ON public.plugin_sessions (instance_id);
-- Backs the user foreign key (account deletes) and the user's open sessions.
CREATE INDEX IF NOT EXISTS plugin_sessions_user_id_idx ON public.plugin_sessions (user_id);
-- Backs the node foreign key (node deletes).
CREATE INDEX IF NOT EXISTS plugin_sessions_node_id_idx ON public.plugin_sessions (node_id) WHERE node_id IS NOT NULL;

-- Service role only: RLS on, no policies, no grants to anon or authenticated.
-- The table holds session secrets.
ALTER TABLE public.plugin_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plugin_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plugin_sessions TO service_role;

-- Opens a session for a plugin instance: locks the instance row, checks it still
-- holds this token and is not revoked, revokes the instance's open sessions,
-- inserts the new one and notes the use on the instance, in one transaction.
-- Locking the instance makes concurrent creates for one instance take turns, so
-- at most one session per instance stays open, and a revoke or a token change
-- that lands between rest-api's token check and this call is seen here. Returns
-- no row when the instance is gone, revoked or has another token. The owner
-- comes from the instance row, never from the caller. rest-api (service role) is
-- the only caller.
CREATE OR REPLACE FUNCTION public.create_plugin_session(
  p_instance_id uuid,
  p_token_hash text,
  p_wire_id text,
  p_secret_ciphertext text,
  p_secret_iv text,
  p_secret_tag text,
  p_protocol_version smallint,
  p_created_ip inet DEFAULT NULL,
  p_lifetime_s integer DEFAULT 86400,
  p_node_id uuid DEFAULT NULL,
  p_client_build text DEFAULT NULL
)
RETURNS TABLE (wire_id text, expires_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
    RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
  END IF;

  SELECT i.user_id INTO v_user_id
  FROM public.obs_plugin_instances i
  WHERE i.id = p_instance_id
    AND i.token_hash = p_token_hash
    AND i.revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.plugin_sessions s
  SET revoked_at = now()
  WHERE s.instance_id = p_instance_id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  UPDATE public.obs_plugin_instances i
  SET last_used_at = now(),
      last_ip = p_created_ip
  WHERE i.id = p_instance_id;

  RETURN QUERY
  INSERT INTO public.plugin_sessions AS s
    (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip,
     expires_at, node_id, client_build)
  VALUES
    (p_wire_id, p_instance_id, v_user_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
     now() + p_lifetime_s * interval '1 second', p_node_id, p_client_build)
  RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.create_plugin_session(
  uuid, text, text, text, text, text, smallint, inet, integer, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_plugin_session(
  uuid, text, text, text, text, text, smallint, inet, integer, uuid, text
) TO service_role;

-- Renews one of the instance's sessions in place: expires_at becomes now() plus
-- the lifetime, so a session is never more than one lifetime ahead. Only a
-- session that is this instance's, not ended, not revoked, not yet expired, and
-- whose instance is not revoked. Returns no row otherwise, the same for every
-- case. The plan check is rest-api's. rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION public.renew_plugin_session(p_wire_id text, p_instance_id uuid, p_lifetime_s integer)
RETURNS TABLE (wire_id text, expires_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
    RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  UPDATE public.plugin_sessions AS s
  SET expires_at = now() + p_lifetime_s * interval '1 second'
  FROM public.obs_plugin_instances i
  WHERE s.wire_id = p_wire_id
    AND s.instance_id = p_instance_id
    AND s.ended_at IS NULL
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND i.id = s.instance_id
    AND i.revoked_at IS NULL
  RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_plugin_session(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_plugin_session(text, uuid, integer) TO service_role;

-- A revoked instance, one that got another token or one that got another owner
-- revokes its open sessions: a session is tied to the token that opened it and
-- carries its owner. Fires for any writer, so a plain UPDATE of the row can't
-- leave a session open. Security invoker: only the service role and postgres
-- write this table, and both may write plugin_sessions.
CREATE OR REPLACE FUNCTION public.revoke_plugin_sessions_for_instance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.plugin_sessions s
  SET revoked_at = now()
  WHERE s.instance_id = NEW.id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_plugin_sessions_for_instance() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER obs_plugin_instances_revoke_plugin_sessions
  AFTER UPDATE OF revoked_at, token_hash, user_id ON public.obs_plugin_instances
  FOR EACH ROW
  WHEN ((NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL)
        OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
        OR NEW.user_id IS DISTINCT FROM OLD.user_id)
  EXECUTE FUNCTION public.revoke_plugin_sessions_for_instance();

-- Revoked is for good: revoked_at never goes back to NULL and never moves.
-- rest-api remembers a revoked token for a few seconds and the website shows
-- when an instance was revoked; both rely on this. A cloud OBS that needs a
-- token again after its instance was revoked gets a new row
-- (issue_cloud_plugin_token below).
CREATE OR REPLACE FUNCTION public.keep_obs_plugin_instance_revoked()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'a revoked plugin instance stays revoked' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public.keep_obs_plugin_instance_revoked() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER obs_plugin_instances_keep_revoked
  BEFORE UPDATE OF revoked_at ON public.obs_plugin_instances
  FOR EACH ROW
  WHEN (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
  EXECUTE FUNCTION public.keep_obs_plugin_instance_revoked();

-- Revokes a plugin instance for good: its token stops working and its open
-- sessions are revoked in the same statement (the trigger above), so an ingest
-- node stops serving them at its next lookup. With p_user_id only that user's
-- instance; without it any instance (a cloud OBS that stops). True when the
-- instance exists (and is the user's), also when it was revoked before; false
-- otherwise. rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION public.revoke_obs_plugin_instance(p_instance_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
  FROM public.obs_plugin_instances i
  WHERE i.id = p_instance_id
    AND (p_user_id IS NULL OR i.user_id = p_user_id)
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.obs_plugin_instances i
  SET revoked_at = now()
  WHERE i.id = p_instance_id
    AND i.revoked_at IS NULL;

  -- The trigger did this when the update above revoked the instance. Run again
  -- for an instance that was revoked before, so "revoked instance, open session"
  -- can't outlive a call of this function.
  UPDATE public.plugin_sessions s
  SET revoked_at = now()
  WHERE s.instance_id = p_instance_id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_obs_plugin_instance(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_obs_plugin_instance(uuid, uuid) TO service_role;

-- Plugin tokens of cloud OBS instances, written by the OBS node through
-- rest-api. Both functions act only on an OBS instance of the calling node, and
-- lock that obs_instances row first, so two calls for one instance run one after
-- the other. rest-api (service role) is the only caller.

-- Gives the cloud OBS instance a new plugin token (its SHA-256): a live plugin
-- instance gets the new token_hash (the trigger revokes its open sessions, so
-- the old token and its sessions are over); a revoked one is deleted (its
-- sessions go with it) and a new row inserted; no row, insert. The owner comes
-- from the OBS instance. False when the OBS instance is not on this node (or
-- does not exist).
CREATE OR REPLACE FUNCTION public.issue_cloud_plugin_token(p_obs_instance_id uuid, p_node_id uuid, p_token_hash text)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_id uuid;
  v_revoked_at timestamptz;
BEGIN
  SELECT o.user_id INTO v_user_id
  FROM public.obs_instances o
  WHERE o.id = p_obs_instance_id
    AND o.node_id = p_node_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT i.id, i.revoked_at INTO v_id, v_revoked_at
  FROM public.obs_plugin_instances i
  WHERE i.obs_instance_id = p_obs_instance_id
  FOR UPDATE;

  IF FOUND AND v_revoked_at IS NULL THEN
    UPDATE public.obs_plugin_instances i
    SET token_hash = p_token_hash
    WHERE i.id = v_id;
    RETURN true;
  END IF;

  IF FOUND THEN
    DELETE FROM public.obs_plugin_instances i WHERE i.id = v_id;
  END IF;

  INSERT INTO public.obs_plugin_instances (user_id, kind, name, obs_instance_id, token_hash)
  VALUES (v_user_id, 'cloud', 'Cloud OBS', p_obs_instance_id, p_token_hash);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_cloud_plugin_token(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_cloud_plugin_token(uuid, uuid, text) TO service_role;

-- Revokes the cloud OBS instance's plugin token (revoke_obs_plugin_instance: the
-- token and its open sessions are over). True when the OBS instance is on this
-- node, also when it has no token or it was revoked before; false otherwise.
CREATE OR REPLACE FUNCTION public.revoke_cloud_plugin_token(p_obs_instance_id uuid, p_node_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM 1
  FROM public.obs_instances o
  WHERE o.id = p_obs_instance_id
    AND o.node_id = p_node_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT i.id INTO v_id
  FROM public.obs_plugin_instances i
  WHERE i.obs_instance_id = p_obs_instance_id;
  IF FOUND THEN
    PERFORM public.revoke_obs_plugin_instance(v_id);
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_cloud_plugin_token(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_cloud_plugin_token(uuid, uuid) TO service_role;

-- A deleted ingest node takes its open sessions with it, as it does for sessions
-- on a stream key: only that node could serve them, and the foreign keys set
-- node_id to NULL, which would let every node. The phone or the plugin opens a
-- new session on another node. Security invoker: only the service role and
-- postgres write ingest_nodes, and both may write these two tables.
CREATE OR REPLACE FUNCTION public.revoke_sessions_of_deleted_ingest_node()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.live_sessions s
  SET revoked_at = now()
  WHERE s.node_id = OLD.id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;

  UPDATE public.plugin_sessions s
  SET revoked_at = now()
  WHERE s.node_id = OLD.id
    AND s.revoked_at IS NULL
    AND s.ended_at IS NULL;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_sessions_of_deleted_ingest_node() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER ingest_nodes_revoke_sessions
  BEFORE DELETE ON public.ingest_nodes
  FOR EACH ROW EXECUTE FUNCTION public.revoke_sessions_of_deleted_ingest_node();

-- Same body as 20270224100000_account_deletion_media_and_ticket_card.sql plus
-- the plugin instances. Without them no session can open for the account while
-- its sign-in account is being deleted.
CREATE OR REPLACE FUNCTION public.delete_user_data_by_user_id(p_user_id uuid, p_reason text DEFAULT 'requested'::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_twitch_user_id text;
  v_discord_user_id text;
BEGIN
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

  SELECT discord_user_id INTO v_discord_user_id
  FROM public.integrations_discord
  WHERE user_id = v_user_id;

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
  IF v_discord_user_id IS NOT NULL THEN
    UPDATE public.platform_events
    SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
    WHERE event_type LIKE 'message.%'
      AND payload->>'discord_user_id' = v_discord_user_id
      AND NOT (payload ? 'text_purged');
  END IF;

  -- Feedback and ticket events: the text they wrote goes too.
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['title', 'description', 'subject', 'contact', 'comment'])
  WHERE subject_user_id = v_user_id
    AND payload ?| ARRAY['title', 'description', 'subject', 'contact', 'comment'];

  -- A renamed ticket: 'from' and 'to' hold its old and new subject. Other
  -- ticket updates keep theirs (a priority, a category name).
  UPDATE public.platform_events
  SET payload = public.strip_platform_event_text(payload, ARRAY['from', 'to'])
  WHERE subject_user_id = v_user_id
    AND event_type = 'ticket.updated'
    AND payload->>'change' = 'renamed'
    AND payload ?| ARRAY['from', 'to'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymise rather than delete, so staff
  -- replies and the timeline still make sense.
  IF v_discord_user_id IS NOT NULL THEN
    -- The timeline of the tickets they opened: their feedback comment and the
    -- subjects of renames go, the rating and the entry stay. Before the
    -- opener is anonymised below, which is what finds their tickets.
    UPDATE public.discord_ticket_events e
    SET detail = e.detail - ARRAY['comment', 'from', 'to']
    FROM public.discord_tickets t
    WHERE t.id = e.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id
      AND e.type IN ('feedback_submitted', 'renamed');

    -- What the bot posted in their tickets: the ticket card repeats the form
    -- they filled in and carries their files, other posts name them. A reply
    -- staff sent from the dashboard is posted by the bot too, and stays.
    UPDATE public.discord_ticket_messages m
    SET content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
    FROM public.discord_tickets t
    WHERE t.id = m.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id
      AND m.author_is_bot
      AND NOT public.is_dashboard_ticket_reply(m.embeds);

    DELETE FROM public.discord_ticket_answers a
    USING public.discord_tickets t
    WHERE t.id = a.ticket_id
      AND t.opener_discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_messages
    SET author_discord_id = NULL, author_name = 'Deleted user', author_avatar_url = NULL,
        content = '', embeds = '[]'::jsonb, attachments = '[]'::jsonb
    WHERE author_discord_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET actor_discord_id = NULL, actor_name = 'Deleted user'
    WHERE actor_discord_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET opener_discord_user_id = 'deleted', opener_name = 'Deleted user',
        subject = 'Removed', description = '', close_reason = NULL, feedback_comment = NULL,
        references_message_url = NULL
    WHERE opener_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET claimed_by_discord_user_id = NULL, claimed_by_name = 'Deleted user'
    WHERE claimed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET closed_by_discord_user_id = NULL, closed_by_name = 'Deleted user', close_reason = NULL
    WHERE closed_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_tickets
    SET close_requested_by = NULL
    WHERE close_requested_by = v_discord_user_id;

    UPDATE public.discord_tickets
    SET created_by_discord_user_id = NULL
    WHERE created_by_discord_user_id = v_discord_user_id;

    DELETE FROM public.discord_ticket_members WHERE discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_members SET added_by_discord_user_id = NULL
    WHERE added_by_discord_user_id = v_discord_user_id;

    UPDATE public.discord_ticket_events
    SET target_discord_id = NULL, target_name = 'Deleted user'
    WHERE target_discord_id = v_discord_user_id;
  END IF;

  -- Discord community data (F21). These tables are keyed by the Discord id
  -- with no foreign key to the account, so nothing cascades to them.
  -- Members without a StreamWizard account are handled by the bot.
  IF v_discord_user_id IS NOT NULL THEN
    DELETE FROM public.discord_daily_activity WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_sessions WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_guild_members WHERE user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = v_discord_user_id;
    DELETE FROM public.discord_voice_rename_blocks WHERE discord_user_id = v_discord_user_id;
    -- Blocks they placed on other members stay, without their name.
    UPDATE public.discord_voice_rename_blocks
    SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
    WHERE blocked_by_discord_user_id = v_discord_user_id;
    -- Settings changes they made stay in the audit trail, without their Discord id.
    UPDATE public.discord_settings_audit
    SET changed_by_discord_id = NULL
    WHERE changed_by_discord_id = v_discord_user_id;
  END IF;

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
