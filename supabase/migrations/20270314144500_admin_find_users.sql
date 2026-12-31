-- The user list of web-admin. The app used to read the ids of everybody with a
-- plan, with Discord or with Twitch, and send them back as a filter. A request
-- can carry only a few hundred of them, so the filters stopped working. Now the
-- database applies them.
--
-- Answers rows of public.users, so the app picks the columns, the order and the
-- page. Service role only, from web-admin after its admin check.

CREATE OR REPLACE FUNCTION public.admin_find_users(p_filter text DEFAULT NULL, p_search text DEFAULT NULL)
RETURNS SETOF public.users
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT u.*
    FROM public.users u
   WHERE CASE p_filter
           WHEN 'paying' THEN EXISTS (
             SELECT 1 FROM public.user_subscriptions s
              WHERE s.user_id = u.id AND public.plan_counts(s.status, s.current_period_end))
           WHEN 'admin' THEN EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id AND r.role = 'admin')
           WHEN 'discord' THEN EXISTS (SELECT 1 FROM public.integrations_discord d WHERE d.user_id = u.id)
           WHEN 'no_twitch' THEN NOT EXISTS (SELECT 1 FROM public.integrations_twitch t WHERE t.user_id = u.id)
           ELSE p_filter IS NULL
         END
     -- A part of a name or email address, or a whole id.
     AND (
       p_search IS NULL
       OR u.id::text = lower(p_search)
       OR strpos(lower(u.name), lower(p_search)) > 0
       OR strpos(lower(u.email), lower(p_search)) > 0
       OR EXISTS (
         SELECT 1 FROM public.integrations_twitch t
          WHERE t.user_id = u.id AND (t.twitch_user_id = p_search OR strpos(lower(t.twitch_username), lower(p_search)) > 0))
       OR EXISTS (
         SELECT 1 FROM public.integrations_discord d
          WHERE d.user_id = u.id AND (d.discord_user_id = p_search OR strpos(lower(d.discord_username), lower(p_search)) > 0))
     );
$$;

REVOKE EXECUTE ON FUNCTION public.admin_find_users(text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_find_users(text, text) TO service_role;
