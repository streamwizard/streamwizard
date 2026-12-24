-- A Discord link counts once the browser that started it finishes it.
--
-- Supabase Auth adds the Discord account when it is approved at Discord. The
-- web app hears about it a moment later, in the browser that started the link,
-- and calls finish_discord_link. In between the link is unfinished:
--
-- * identity_data->'link_finished' is false. Without that key a Discord counts,
--   so every Discord from before this migration stays as it is.
-- * That Discord doesn't sign in, has no email address and isn't on the
--   account's ban record.
-- * It comes off the account when that starts a new link, or after five
--   minutes, and can then be linked to any account. Supabase Auth takes a
--   link's code for five minutes, so by then nothing can finish it any more.
--
-- Like the other triggers on auth.identities: security definer and owned by
-- postgres, because Supabase Auth writes the table with its own role.

-- Fail instead of queueing sign-ins behind a lock this migration can't get.
SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- A new Discord starts unfinished.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_new_discord_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.identity_data := (NEW.identity_data - 'email') || '{"link_finished": false}';
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.mark_new_discord_link() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.mark_new_discord_link() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS mark_new_discord_link ON auth.identities;
CREATE TRIGGER mark_new_discord_link
  BEFORE INSERT ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider = 'discord')
  EXECUTE FUNCTION public.mark_new_discord_link();

-- ---------------------------------------------------------------------------
-- An unfinished one doesn't sign in. Supabase Auth replaces identity_data at
-- every sign-in; only finish_discord_link writes link_finished: true.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refuse_unfinished_discord_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'unfinished_link' USING ERRCODE = 'P0001';
END;
$$;

ALTER FUNCTION public.refuse_unfinished_discord_link() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refuse_unfinished_discord_link() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refuse_unfinished_discord_link ON auth.identities;
CREATE TRIGGER refuse_unfinished_discord_link
  BEFORE UPDATE OF identity_data ON auth.identities
  FOR EACH ROW
  WHEN (OLD.provider = 'discord'
    AND OLD.identity_data->'link_finished' = 'false'
    AND NEW.identity_data->'link_finished' IS DISTINCT FROM 'true')
  EXECUTE FUNCTION public.refuse_unfinished_discord_link();

-- ---------------------------------------------------------------------------
-- An identity written for an account with a ban record joins that record: a
-- Discord when its link is finished, any other one when it is added.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TRIGGER add_identity_to_ban
  AFTER INSERT ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider <> 'discord')
  EXECUTE FUNCTION public.add_identity_to_ban();

CREATE OR REPLACE TRIGGER add_finished_discord_to_ban
  AFTER UPDATE OF identity_data ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider = 'discord'
    AND OLD.identity_data->'link_finished' = 'false'
    AND NEW.identity_data->'link_finished' = 'true')
  EXECUTE FUNCTION public.add_identity_to_ban();

RESET lock_timeout;

-- ---------------------------------------------------------------------------
-- Copies the account's identities onto a new ban record. Body starts from
-- 20270220100000; leaving out an unfinished Discord is new.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.copy_identities_to_ban()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.banned_identities (ban_id, provider, provider_id)
  SELECT NEW.id, i.provider, i.provider_id
  FROM auth.identities i
  WHERE i.user_id = NEW.user_id
    AND i.provider_id <> i.user_id::text
    AND i.identity_data->'link_finished' IS DISTINCT FROM 'false'
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.copy_identities_to_ban() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.copy_identities_to_ban() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The web app's Discord callback, once it has exchanged the code and Discord
-- has said whose it is. Body starts from link_discord_integration(text) in
-- 20270219120100; the user is an argument now, and the identity is marked and
-- gets the address Discord gives for the link. That stays only when Discord
-- has confirmed it (20270226200000). A link the previous web app finishes goes
-- without one.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finish_discord_link(p_user_id uuid, p_discord_user_id text, p_email text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_identity jsonb;
    v_username text;
    v_avatar text;
BEGIN
    UPDATE auth.identities i
    SET identity_data = i.identity_data || jsonb_strip_nulls(jsonb_build_object('link_finished', true, 'email', p_email))
    WHERE i.user_id = p_user_id
      AND i.provider = 'discord'
      AND i.provider_id = p_discord_user_id
    RETURNING i.identity_data INTO v_identity;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Discord account is not linked to this user' USING ERRCODE = '42501';
    END IF;

    -- The same claims the Discord callback checks before it calls this.
    v_username := left(NULLIF(v_identity->>'full_name', ''), 100);
    IF v_username IS NULL THEN
        RAISE EXCEPTION 'Discord identity has no name' USING ERRCODE = '22023';
    END IF;

    v_avatar := NULLIF(v_identity->>'avatar_url', '');
    IF char_length(v_avatar) > 500 THEN
        v_avatar := NULL;
    END IF;

    INSERT INTO public.integrations (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username, avatar)
    VALUES (p_user_id, p_discord_user_id, v_username, v_avatar)
    ON CONFLICT (user_id) DO UPDATE SET
        discord_user_id = EXCLUDED.discord_user_id,
        discord_username = EXCLUDED.discord_username,
        avatar = EXCLUDED.avatar;
END;
$$;

COMMENT ON FUNCTION public.finish_discord_link(uuid, text, text) IS
  'Finishes a Discord link and writes the integrations_discord row. The id and the address are what Discord answered for the token of this link. Service role only.';

ALTER FUNCTION public.finish_discord_link(uuid, text, text) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.finish_discord_link(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_discord_link(uuid, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- The previous web app finishes its links with the user's session, through
-- link_discord_integration. A release changes the database first and the apps
-- minutes later, so that keeps working for a day. After that the function only
-- takes a link that is finished. Both versions of it go in a later migration.
-- ---------------------------------------------------------------------------
DO $do$
BEGIN
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION public.previous_web_app_finishes_links()
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SET search_path = ''
    AS $body$ SELECT now() < timestamptz %L $body$
  $f$, now() + interval '1 day');
END;
$do$;

ALTER FUNCTION public.previous_web_app_finishes_links() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.previous_web_app_finishes_links() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.link_discord_integration(p_discord_user_id text)
RETURNS void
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

    -- Asks for a Discord that counts: one that is added while this runs isn't
    -- seen yet, and is refused too.
    IF NOT public.previous_web_app_finishes_links() AND NOT EXISTS (
        SELECT 1 FROM auth.identities i
        WHERE i.user_id = v_user_id
          AND i.provider = 'discord'
          AND i.provider_id = p_discord_user_id
          AND i.identity_data->'link_finished' IS DISTINCT FROM 'false'
    ) THEN
        RAISE EXCEPTION 'unfinished_link' USING ERRCODE = '42501';
    END IF;

    PERFORM public.finish_discord_link(v_user_id, p_discord_user_id);
END;
$$;

ALTER FUNCTION public.link_discord_integration(text) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.link_discord_integration(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_discord_integration(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- As when Supabase Auth takes a sign-in method off: the account's list of
-- providers follows. Accounts that are left with none keep the list they had.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_sign_in_providers(p_user_ids uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE auth.users u
  SET raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb)
        || jsonb_build_object('provider', p.providers[1], 'providers', to_jsonb(p.providers)),
      updated_at = now()
  FROM (
    SELECT f.user_id, array_agg(f.provider ORDER BY f.first_at, f.provider) AS providers
    FROM (
      SELECT i.user_id, i.provider, min(i.created_at) AS first_at
      FROM auth.identities i
      WHERE i.user_id = ANY (p_user_ids)
      GROUP BY i.user_id, i.provider
    ) f
    GROUP BY f.user_id
  ) p
  WHERE u.id = p.user_id;
$$;

ALTER FUNCTION public.refresh_sign_in_providers(uuid[]) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refresh_sign_in_providers(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The web app calls this when an account starts a link. Supabase Auth refuses
-- a Discord that is on the account already, so what an earlier try left behind
-- comes off first: an unfinished one, and without a linked Discord every one.
-- An account without Twitch keeps what it has, because Discord can't be added
-- to it again.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_discord_link(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = p_user_id AND i.provider = 'twitch') THEN
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.integrations_discord d WHERE d.user_id = p_user_id) THEN
    -- Nothing is linked. This one also moves an address that came from Discord.
    PERFORM public.admin_remove_discord_sign_in(p_user_id);
    RETURN;
  END IF;

  DELETE FROM auth.identities i
  WHERE i.user_id = p_user_id AND i.provider = 'discord' AND i.identity_data->'link_finished' = 'false';
  IF FOUND THEN
    PERFORM public.refresh_sign_in_providers(ARRAY[p_user_id]);
  END IF;
END;
$$;

ALTER FUNCTION public.start_discord_link(uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.start_discord_link(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_discord_link(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- What is still unfinished after five minutes comes off again.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_unfinished_discord_links()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_users uuid[];
BEGIN
  WITH gone AS (
    DELETE FROM auth.identities i
    WHERE i.provider = 'discord'
      AND i.identity_data->'link_finished' = 'false'
      AND i.created_at < now() - interval '5 minutes'
    RETURNING i.user_id
  )
  SELECT array_agg(g.user_id) INTO v_users FROM gone g;

  PERFORM public.refresh_sign_in_providers(v_users);
  RETURN coalesce(cardinality(v_users), 0);
END;
$$;

ALTER FUNCTION public.remove_unfinished_discord_links() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.remove_unfinished_discord_links() FROM PUBLIC, anon, authenticated, service_role;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'remove-unfinished-discord-links',
    '* * * * *',
    $$ SELECT public.remove_unfinished_discord_links(); $$
);
