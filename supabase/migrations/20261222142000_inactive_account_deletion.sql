-- Accounts with no activity for 24 months are deleted, with a warning email
-- 30 days before (privacy policy, section 5). rest-api's inactive-accounts job
-- does the work; this migration gives it the data it needs:
--
-- * account_last_activity(): the latest of sign-up, last sign-in, the last
--   session refresh (the dashboard refreshes its session while it's open) and
--   the last stream start (overlays and the bot work without signing in, so a
--   streamer who uses them is active).
-- * account_has_plan(): accounts with a paid or admin-granted plan are never
--   listed, warned or deleted.
-- * account_inactivity_warnings: one row per account. It is claimed before the
--   email goes out (sent_at NULL, counts for nothing) and only counts once
--   confirm_inactivity_warning() records that the email was accepted. The 30
--   days start there.
-- * list_inactive_accounts(): accounts whose last activity is before a cutoff,
--   with their email and any warning that counts.
-- * inactive_account_is_due(): the last check, right before the deletion.
-- * clear_stale_inactivity_warnings(): drops the warning of an account that
--   came back or got a plan, so a later inactive stretch starts over.
-- * delete_user_data accepts the new 'inactive' reason, so the user.deleted
--   event says why the account went. Function body otherwise unchanged from
--   20261025120000_keep_shared_clips_on_user_delete.sql.

-- Service-role only: RLS on, no policies, no grants to anon/authenticated.
CREATE TABLE IF NOT EXISTS public.account_inactivity_warnings (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  -- When a job run took this account to warn it. Keeps two runs from mailing
  -- the same account.
  claimed_at timestamptz NOT NULL DEFAULT now(),
  -- When the email provider accepted the warning. NULL: no warning yet.
  sent_at timestamptz,
  -- When the account goes if it stays inactive. Set together with sent_at and
  -- never earlier than 30 days after it, so the notice period is always full.
  deletion_due_at timestamptz,
  CONSTRAINT account_inactivity_warnings_sent_check CHECK ((sent_at IS NULL) = (deletion_due_at IS NULL)),
  CONSTRAINT account_inactivity_warnings_notice_check CHECK (deletion_due_at >= sent_at + interval '30 days')
);

ALTER TABLE public.account_inactivity_warnings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_inactivity_warnings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_inactivity_warnings TO service_role;

-- Latest activity per account (see the header for what counts).
CREATE OR REPLACE FUNCTION public.account_last_activity(p_user_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT GREATEST(
    u.created_at,
    u.last_sign_in_at,
    (SELECT max(s.updated_at) FROM auth.sessions s WHERE s.user_id = u.id),
    (
      SELECT max(bls.stream_started_at)
      FROM public.integrations_twitch it
      JOIN public.broadcaster_live_status bls ON bls.broadcaster_id = it.twitch_user_id
      WHERE it.user_id = u.id
    )
  )
  FROM auth.users u
  WHERE u.id = p_user_id;
$$;

ALTER FUNCTION public.account_last_activity(uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.account_last_activity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_last_activity(uuid) TO service_role;

-- A paid plan or an admin grant. A Stripe subscription counts on its status
-- alone: right after a renewal its period end can be behind for a moment. A
-- grant stays 'active' after it lapses, so there the period end decides.
CREATE OR REPLACE FUNCTION public.account_has_plan(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_subscriptions s
    WHERE s.user_id = p_user_id
      AND s.status IN ('active', 'trialing', 'past_due')
      AND (
        s.stripe_subscription_id IS NOT NULL
        OR s.current_period_end IS NULL
        OR s.current_period_end > now()
      )
  );
$$;

ALTER FUNCTION public.account_has_plan(uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.account_has_plan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_has_plan(uuid) TO service_role;

-- Takes an account to warn. False when it already has a sent warning, or when
-- another run took it in the last hour. An older claim without a sent email
-- was left behind by a run that stopped halfway, so it is taken over.
CREATE OR REPLACE FUNCTION public.claim_inactivity_warning(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.account_inactivity_warnings AS w (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO UPDATE SET claimed_at = now()
    WHERE w.sent_at IS NULL AND w.claimed_at < now() - interval '1 hour';
  RETURN FOUND;
END;
$$;

ALTER FUNCTION public.claim_inactivity_warning(uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.claim_inactivity_warning(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_inactivity_warning(uuid) TO service_role;

-- Records that the email provider accepted the warning; from here it counts.
-- The due date moves up to 30 days from now when it would be sooner.
CREATE OR REPLACE FUNCTION public.confirm_inactivity_warning(p_user_id uuid, p_deletion_due_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.account_inactivity_warnings
  SET sent_at = now(),
      deletion_due_at = GREATEST(p_deletion_due_at, now() + interval '30 days')
  WHERE user_id = p_user_id AND sent_at IS NULL;
  RETURN FOUND;
END;
$$;

ALTER FUNCTION public.confirm_inactivity_warning(uuid, timestamptz) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.confirm_inactivity_warning(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_inactivity_warning(uuid, timestamptz) TO service_role;

-- Accounts last active before p_inactive_before, oldest first. Accounts with a
-- plan, or without an email address to warn, are left out: nothing may happen
-- to them. warned_at and deletion_due_at are only set for a warning that was
-- sent and still counts.
CREATE OR REPLACE FUNCTION public.list_inactive_accounts(p_inactive_before timestamptz, p_limit integer)
RETURNS TABLE (
  user_id uuid,
  email text,
  last_active_at timestamptz,
  warned_at timestamptz,
  deletion_due_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.id, a.email, a.last_active_at, w.sent_at, w.deletion_due_at
  FROM (
    SELECT u.id, u.email::text AS email, public.account_last_activity(u.id) AS last_active_at
    FROM auth.users u
    WHERE btrim(COALESCE(u.email, '')) <> ''
  ) a
  LEFT JOIN public.account_inactivity_warnings w
    ON w.user_id = a.id AND w.sent_at IS NOT NULL AND w.claimed_at >= a.last_active_at
  WHERE a.last_active_at < p_inactive_before
    AND NOT public.account_has_plan(a.id)
  ORDER BY a.last_active_at
  LIMIT p_limit;
$$;

ALTER FUNCTION public.list_inactive_accounts(timestamptz, integer) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.list_inactive_accounts(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_inactive_accounts(timestamptz, integer) TO service_role;

-- True while the account may be deleted: its warning was sent, the full notice
-- has passed since, it was last active before p_inactive_before and not since
-- the warning, and it has no plan. The job asks this right before it deletes.
CREATE OR REPLACE FUNCTION public.inactive_account_is_due(p_user_id uuid, p_inactive_before timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.account_inactivity_warnings w
    WHERE w.user_id = p_user_id
      AND w.sent_at <= now() - interval '30 days'
      AND w.deletion_due_at <= now()
      AND public.account_last_activity(w.user_id) < LEAST(p_inactive_before, w.claimed_at)
      AND NOT public.account_has_plan(w.user_id)
  );
$$;

ALTER FUNCTION public.inactive_account_is_due(uuid, timestamptz) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.inactive_account_is_due(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inactive_account_is_due(uuid, timestamptz) TO service_role;

-- Drops warnings for accounts that were active after being warned or that have
-- a plan now, so a later inactive stretch starts with a new warning. Returns
-- how many went.
CREATE OR REPLACE FUNCTION public.clear_stale_inactivity_warnings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.account_inactivity_warnings w
  WHERE public.account_last_activity(w.user_id) > w.claimed_at
     OR public.account_has_plan(w.user_id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.clear_stale_inactivity_warnings() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.clear_stale_inactivity_warnings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_stale_inactivity_warnings() TO service_role;

CREATE OR REPLACE FUNCTION public.delete_user_data(
  p_twitch_user_id text,
  p_reason text DEFAULT 'requested',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_user_id uuid;
  v_discord_user_id text;
BEGIN
  SELECT user_id INTO v_user_id
  FROM public.integrations_twitch
  WHERE twitch_user_id = p_twitch_user_id;

  IF v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Read the Discord id before the integration rows go.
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
  SET payload = public.strip_platform_event_text(payload, ARRAY['description', 'subject', 'contact', 'comment'])
  WHERE subject_user_id = v_user_id
    AND payload ?| ARRAY['description', 'subject', 'contact', 'comment'];

  -- The integrations delete below cascades to integrations_discord; that is
  -- part of this deletion, not a separate unlink. Transaction-local.
  PERFORM set_config('streamwizard.suppress_discord_unlink_event', 'on', true);

  -- Discord ticket history (SW-351): anonymise rather than delete, so staff
  -- replies and the timeline still make sense.
  IF v_discord_user_id IS NOT NULL THEN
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

  DELETE FROM public.clip_folder_junction WHERE user_id = v_user_id;
  DELETE FROM public.pending_clips WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.twitch_clip_syncs WHERE user_id = v_user_id;
  DELETE FROM public.stream_events WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.stream_viewer_counts WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.broadcaster_live_status WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.overlay_widget_instances WHERE user_id = v_user_id;
  DELETE FROM public.overlay_items WHERE scene_id IN (
    SELECT id FROM public.overlay_scenes WHERE user_id = v_user_id
  );
  DELETE FROM public.overlay_scenes WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widget_library_entries WHERE user_id = v_user_id;
  DELETE FROM public.overlay_widgets WHERE user_id = v_user_id;
  DELETE FROM public.commands WHERE channel_id = p_twitch_user_id;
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
  DELETE FROM public.vods WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.clip_folders WHERE user_id = v_user_id;
  DELETE FROM public.testimonials WHERE user_id = v_user_id;
  DELETE FROM public.feedback WHERE user_id = v_user_id;
  DELETE FROM public.system_events WHERE broadcaster_id = p_twitch_user_id;
  DELETE FROM public.irl_geo_track WHERE user_id = v_user_id;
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

ALTER FUNCTION public.delete_user_data(text, text, uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.delete_user_data(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_data(text, text, uuid) TO service_role;
