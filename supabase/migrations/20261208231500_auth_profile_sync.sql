-- SW-539: account rows that can't end up half-made, and one source per profile field.
--
-- Before: handle_new_user and handle_new_user_integration (AFTER INSERT on
-- auth.users) ended in EXCEPTION WHEN OTHERS ... RETURN NEW, so any failure
-- left an auth user with no public.users row or no integration rows, and they
-- only ran on INSERT, so nothing repaired it. users.name/avatar_url/email were
-- written once at sign-up and never again; integrations_twitch's name and
-- picture were never refreshed either.
--
-- After:
-- * Errors in the sign-up triggers abort the sign-up (GoTrue shows the user an
--   error, the Twitch callback reports it). Two cases stay soft on purpose:
--   the user.created event (emit_platform_event logs and returns null on its
--   own errors; a staff feed, not part of the account) and a
--   Twitch id another account already holds (logged as user.twitch_conflict
--   for staff; raising would roll that event back. The Twitch callback then
--   fails visibly because the account has no Twitch row to save tokens on).
-- * users.email may be null (a provider can return none) and follows
--   auth.users.email.
-- * Every Twitch sign-in (GoTrue updates auth.identities) repairs missing rows
--   and refreshes the Twitch name and picture. integrations_twitch is the
--   source for name and picture; users.name/avatar_url are kept as a copy so
--   their readers need no join.
-- * The email copies on integrations_twitch / integrations_discord are no
--   longer written and are cleared; the columns go in a later migration.
-- * log_user_role_change no longer swallows errors: an admin grant or revoke
--   whose audit event fails (emit_platform_event returns null) is refused.
--
-- Latest bodies: handle_new_user / handle_new_user_integration /
-- insert_twitch_integration (20261028130300 + 20261104100000 search_path),
-- link_discord_integration (20261028130400), log_user_role_change (20260915120000).

ALTER TABLE public.users ALTER COLUMN email DROP NOT NULL;

-- ---------------------------------------------------------------------------
-- public.users row from auth.users: insert, or follow the email.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_user_row(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.users (id, email, name, avatar_url)
  SELECT a.id, a.email,
         COALESCE(a.raw_user_meta_data->>'name', a.email, ''),
         a.raw_user_meta_data->>'avatar_url'
  FROM auth.users a
  WHERE a.id = p_user_id
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email
  WHERE public.users.email IS DISTINCT FROM EXCLUDED.email;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_row(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.upsert_user_row(NEW.id);

  IF TG_OP = 'INSERT' THEN
    -- A staff feed, not part of the account: emit_platform_event never raises.
    PERFORM public.emit_platform_event(
        'user.created',
        NEW.id,
        NULL,
        CASE WHEN NEW.raw_app_meta_data->>'provider' = 'twitch' THEN
          jsonb_build_object(
            'twitch_username', NEW.raw_user_meta_data->>'nickname',
            'twitch_user_id', NEW.raw_user_meta_data->>'provider_id',
            'avatar_url', NEW.raw_user_meta_data->>'avatar_url'
          )
        ELSE '{}'::jsonb END
      );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_email_updated ON auth.users;
CREATE TRIGGER on_auth_user_email_updated
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW
  WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION public.handle_new_user();

-- ---------------------------------------------------------------------------
-- integrations_twitch from Twitch identity data (sign-up metadata or
-- auth.identities.identity_data). Returns false when another account already
-- holds this Twitch id; nothing is written then.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.insert_twitch_integration(uuid, jsonb);

CREATE FUNCTION public.insert_twitch_integration(p_user_id uuid, provider_data jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_twitch_user_id text := provider_data->>'provider_id';
  v_username text := COALESCE(provider_data->>'nickname', provider_data->>'name');
  v_picture text := provider_data->>'avatar_url';
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.integrations_twitch
    WHERE twitch_user_id = v_twitch_user_id AND user_id <> p_user_id
  ) THEN
    RETURN false;
  END IF;

  -- The account is tied to another channel (a second Twitch identity linked
  -- later): that channel's row and the users copy stay as they are.
  IF EXISTS (
    SELECT 1 FROM public.integrations_twitch
    WHERE user_id = p_user_id AND twitch_user_id IS DISTINCT FROM v_twitch_user_id
  ) THEN
    RETURN true;
  END IF;

  INSERT INTO public.integrations (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;

  -- twitch_user_id is never changed here: other tables reference it.
  INSERT INTO public.integrations_twitch (
    user_id, token_expires_at, twitch_username, twitch_user_id,
    profile_image_url, broadcaster_type, description
  ) VALUES (
    p_user_id,
    (provider_data->>'expires_at')::timestamptz,
    v_username,
    v_twitch_user_id,
    v_picture,
    provider_data->'custom_claims'->>'broadcaster_type',
    provider_data->'custom_claims'->>'description'
  )
  ON CONFLICT (user_id) DO UPDATE SET
    twitch_username = EXCLUDED.twitch_username,
    profile_image_url = EXCLUDED.profile_image_url,
    broadcaster_type = EXCLUDED.broadcaster_type,
    description = EXCLUDED.description,
    updated_at = now()
  WHERE (public.integrations_twitch.twitch_username, public.integrations_twitch.profile_image_url,
         public.integrations_twitch.broadcaster_type, public.integrations_twitch.description)
        IS DISTINCT FROM
        (EXCLUDED.twitch_username, EXCLUDED.profile_image_url, EXCLUDED.broadcaster_type, EXCLUDED.description);

  -- users.name / avatar_url are a copy of the Twitch profile.
  UPDATE public.users
  SET name = v_username, avatar_url = COALESCE(v_picture, avatar_url), updated_at = now()
  WHERE id = p_user_id
    AND (name, avatar_url) IS DISTINCT FROM (v_username, COALESCE(v_picture, avatar_url));

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_twitch_integration(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- Sign-up: integration rows. Only Twitch signs users up; other providers are
-- linked later (link_discord_integration) and get just the integrations row here.
CREATE OR REPLACE FUNCTION public.handle_new_user_integration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_provider public.provider_type;
  v_existing_user_id uuid;
BEGIN
  BEGIN
    v_provider := (NEW.raw_app_meta_data->>'provider')::public.provider_type;
  EXCEPTION WHEN invalid_text_representation THEN
    -- email and other non-integration providers: nothing to write.
    RETURN NEW;
  END;

  PERFORM public.insert_integration(NEW.id);

  IF v_provider = 'twitch' AND NOT public.insert_twitch_integration(NEW.id, NEW.raw_user_meta_data) THEN
    SELECT user_id INTO v_existing_user_id
    FROM public.integrations_twitch
    WHERE twitch_user_id = NEW.raw_user_meta_data->>'provider_id';

    PERFORM public.emit_platform_event(
      'user.twitch_conflict',
      NEW.id,
      NULL,
      jsonb_build_object(
        'twitch_username', NEW.raw_user_meta_data->>'nickname',
        'twitch_user_id', NEW.raw_user_meta_data->>'provider_id',
        'avatar_url', NEW.raw_user_meta_data->>'avatar_url',
        'existing_user_id', v_existing_user_id
      )
    );
    RAISE WARNING 'handle_new_user_integration: Twitch id % already linked to %',
      NEW.raw_user_meta_data->>'provider_id', v_existing_user_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user_integration() FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.insert_discord_integration(uuid, jsonb);

-- ---------------------------------------------------------------------------
-- Every Twitch sign-in: GoTrue rewrites the identity row. Repair missing rows
-- and refresh the Twitch name and picture.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_twitch_identity_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.upsert_user_row(NEW.user_id);
  IF NOT public.insert_twitch_integration(NEW.user_id, NEW.identity_data) THEN
    -- Logged once at sign-up (user.twitch_conflict); not again on every sign-in.
    RAISE WARNING 'handle_twitch_identity_update: Twitch id % held by another account',
      NEW.identity_data->>'provider_id';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_twitch_identity_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_twitch_identity_updated ON auth.identities;
CREATE TRIGGER on_auth_twitch_identity_updated
  AFTER UPDATE ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider = 'twitch')
  EXECUTE FUNCTION public.handle_twitch_identity_update();

-- ---------------------------------------------------------------------------
-- Email copies on the integration rows: no longer written, cleared.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.link_discord_integration(
    p_discord_user_id text,
    p_discord_username text,
    p_avatar text,
    p_email text  -- ignored since SW-539; the parameter goes with the column
) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $$
DECLARE
    v_user_id uuid := auth.uid();
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.identities
        WHERE user_id = v_user_id
          AND provider = 'discord'
          AND provider_id = p_discord_user_id
    ) THEN
        RAISE EXCEPTION 'Discord account is not linked to this user' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.integrations (user_id) VALUES (v_user_id) ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username, avatar)
    VALUES (v_user_id, p_discord_user_id, p_discord_username, p_avatar)
    ON CONFLICT (user_id) DO UPDATE SET
        discord_user_id = EXCLUDED.discord_user_id,
        discord_username = EXCLUDED.discord_username,
        avatar = EXCLUDED.avatar;
END;
$$;

REVOKE ALL ON FUNCTION public.link_discord_integration(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_discord_integration(text, text, text, text) TO authenticated, service_role;

UPDATE public.integrations_twitch SET email = NULL WHERE email IS NOT NULL;
UPDATE public.integrations_discord SET email = NULL WHERE email IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Audit event or no role change.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_user_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.user_roles;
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
  IF public.emit_platform_event(
    CASE WHEN TG_OP = 'DELETE' THEN 'admin.role_revoked' ELSE 'admin.role_granted' END,
    v_row.user_id, NULL,
    public.platform_event_identity(v_row.user_id) || jsonb_build_object('role', v_row.role)
  ) IS NULL THEN
    RAISE EXCEPTION 'log_user_role_change: audit event for % on % failed', v_row.role, v_row.user_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- ---------------------------------------------------------------------------
-- Backfill the copies. Missing rows are not recreated here: an auth user
-- without rows may be a deletion whose last step failed. A real user's next
-- Twitch sign-in repairs them.
-- ---------------------------------------------------------------------------
UPDATE public.users u SET email = a.email
FROM auth.users a
WHERE a.id = u.id AND u.email IS DISTINCT FROM a.email;

UPDATE public.users u
SET name = t.twitch_username, avatar_url = COALESCE(t.profile_image_url, u.avatar_url)
FROM public.integrations_twitch t
WHERE t.user_id = u.id
  AND (u.name, u.avatar_url) IS DISTINCT FROM (t.twitch_username, COALESCE(t.profile_image_url, u.avatar_url));
