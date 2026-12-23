-- link_discord_integration takes the Discord name and picture from the
-- caller's own Discord identity (auth.identities, written by the Auth server
-- after a completed OAuth round trip) instead of from its arguments, so the
-- row always shows what Discord returned.
--
-- * link_discord_integration(text) is the new entry point: the Discord id is
--   the only argument, and it still has to be one of the caller's identities.
--   A name is cut at 100 characters and a picture address longer than 500 is
--   left out; Discord's own are far shorter.
-- * The four-argument version stays for web builds from before this change
--   and hands over to the new one. Its name, picture and email arguments are
--   ignored. It goes in a later migration, once no build calls it.
--
-- The body starts from the latest definition (20261222160000_auth_profile_sync.sql).

CREATE FUNCTION public.link_discord_integration(p_discord_user_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid := auth.uid();
    v_identity jsonb;
    v_username text;
    v_avatar text;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    SELECT i.identity_data INTO v_identity
    FROM auth.identities i
    WHERE i.user_id = v_user_id
      AND i.provider = 'discord'
      AND i.provider_id = p_discord_user_id;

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

    INSERT INTO public.integrations (user_id) VALUES (v_user_id) ON CONFLICT (user_id) DO NOTHING;

    INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username, avatar)
    VALUES (v_user_id, p_discord_user_id, v_username, v_avatar)
    ON CONFLICT (user_id) DO UPDATE SET
        discord_user_id = EXCLUDED.discord_user_id,
        discord_username = EXCLUDED.discord_username,
        avatar = EXCLUDED.avatar;
END;
$$;

ALTER FUNCTION public.link_discord_integration(text) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.link_discord_integration(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_discord_integration(text) TO authenticated, service_role;

-- Security invoker now: the one-argument version does the work and the checks.
CREATE OR REPLACE FUNCTION public.link_discord_integration(
    p_discord_user_id text,
    p_discord_username text,
    p_avatar text,
    p_email text
) RETURNS void
    LANGUAGE sql
    SET search_path = ''
    AS $$
    SELECT public.link_discord_integration(p_discord_user_id);
$$;

REVOKE ALL ON FUNCTION public.link_discord_integration(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_discord_integration(text, text, text, text) TO authenticated, service_role;
