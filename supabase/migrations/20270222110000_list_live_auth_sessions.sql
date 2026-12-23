-- Which of these sign-in sessions still exist, for ws-server: once a minute it
-- closes the dashboard sockets of people who have signed out. A session keeps
-- its id when its access token is renewed, so this also works for a socket
-- that was opened hours ago. Service role only.

CREATE OR REPLACE FUNCTION public.list_live_auth_sessions(p_session_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.id
  FROM auth.sessions s
  WHERE s.id = ANY (p_session_ids)
    AND (s.not_after IS NULL OR s.not_after > now());
$$;

ALTER FUNCTION public.list_live_auth_sessions(uuid[]) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.list_live_auth_sessions(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_live_auth_sessions(uuid[]) TO service_role;
