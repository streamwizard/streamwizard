-- Role changes name the admin who made them.
--
-- user_roles is written with the service role, so the database only knows who
-- acted when the caller says so. The dashboard now changes roles through two
-- functions that take the acting admin:
--
--   grant_user_role(p_user_id, p_role, p_actor)   returns the new row's id
--   revoke_user_role(p_role_id, p_actor)
--
-- Both refuse an actor who is not an admin, then hand the actor to the
-- trigger through streamwizard.role_change_actor, set for the one write only.
-- log_user_role_change (20261222160000) stays the one place the event is
-- written: it stores the actor in platform_events.actor_user_id and adds
-- actor_twitch_username and actor_avatar_url to the payload, like the other
-- dashboard actions do. A role row written any other way (SQL by hand, the
-- seed) is logged as before, without an actor.
--
-- delete_user_data still switches the event off with
-- streamwizard.suppress_role_event; that check comes first.

CREATE OR REPLACE FUNCTION public.log_user_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.user_roles;
  v_actor uuid;
  v_payload jsonb;
BEGIN
  -- delete_user_data removes the rows as part of the account; not a revoke.
  IF current_setting('streamwizard.suppress_role_event', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  -- Only staff roles; the log labels say "Admin role".
  IF v_row.role NOT IN ('admin', 'smp_admin') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Set by grant_user_role and revoke_user_role, empty for any other write.
  v_actor := NULLIF(current_setting('streamwizard.role_change_actor', true), '')::uuid;
  v_payload := public.platform_event_identity(v_row.user_id) || jsonb_build_object('role', v_row.role);
  IF v_actor IS NOT NULL THEN
    v_payload := v_payload || (
      SELECT jsonb_strip_nulls(jsonb_build_object(
        'actor_twitch_username', a.identity ->> 'twitch_username',
        'actor_avatar_url', a.identity ->> 'avatar_url'))
      FROM (SELECT public.platform_event_identity(v_actor) AS identity) AS a
    );
  END IF;
  -- emit_platform_event returns null when it could not write the event.
  IF public.emit_platform_event(
    CASE WHEN TG_OP = 'DELETE' THEN 'admin.role_revoked' ELSE 'admin.role_granted' END,
    v_row.user_id, v_actor, v_payload
  ) IS NULL THEN
    RAISE EXCEPTION 'log_user_role_change: audit event for % on % failed', v_row.role, v_row.user_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Security invoker: the service role already writes user_roles.
CREATE OR REPLACE FUNCTION public.grant_user_role(p_user_id uuid, p_role text, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_actor IS NULL OR NOT public.check_user_role(p_actor, 'admin') THEN
    RAISE EXCEPTION 'grant_user_role: the actor must be an admin' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('streamwizard.role_change_actor', p_actor::text, true);
  INSERT INTO public.user_roles (user_id, role) VALUES (p_user_id, p_role) RETURNING id INTO v_id;
  -- Cleared again, so a later write in the same transaction is not logged under this admin.
  PERFORM set_config('streamwizard.role_change_actor', '', true);
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_user_role(p_role_id uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_actor IS NULL OR NOT public.check_user_role(p_actor, 'admin') THEN
    RAISE EXCEPTION 'revoke_user_role: the actor must be an admin' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('streamwizard.role_change_actor', p_actor::text, true);
  DELETE FROM public.user_roles WHERE id = p_role_id;
  PERFORM set_config('streamwizard.role_change_actor', '', true);
END;
$$;

REVOKE ALL ON FUNCTION public.grant_user_role(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_user_role(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_user_role(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_user_role(uuid, uuid) TO service_role;
