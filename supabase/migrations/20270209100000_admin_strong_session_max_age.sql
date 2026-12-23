-- An authenticator code keeps an admin session strong for 12 hours.
--
-- is_strong_admin() asks for the admin role and a TOTP-verified (aal2)
-- session. It now also asks when the code was entered. Supabase Auth lists
-- every sign-in method of a session in the token's `amr` claim, as
-- {"method": ..., "timestamp": <seconds>}, and moves the `totp` entry's time
-- forward each time a code is verified; a token refresh leaves it alone. The
-- `totp` entry has to be less than 12 hours old. Entering a code again on
-- web-admin's /auth/verify renews it, without a new Twitch sign-in.
--
-- A token that doesn't say when the code was entered (no `amr`, no `totp`
-- entry, a time that isn't a number) is not a strong session.
--
-- web-admin applies the same rule in isStrongSession
-- (packages/supabase/src/auth/session-strength.ts). The limit there is
-- STRONG_SESSION_MAX_AGE_MS; session-strength.test.ts reads the interval
-- below and fails when the two differ.
--
-- The function also moves to an empty search_path, like every other
-- security definer function; each name in it is schema-qualified.

CREATE OR REPLACE FUNCTION public.is_strong_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.check_user_role('admin')
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(auth.jwt() -> 'amr') = 'array' THEN auth.jwt() -> 'amr' ELSE '[]'::jsonb END
      ) AS entry
      WHERE entry ->> 'method' = 'totp'
        AND CASE
          WHEN jsonb_typeof(entry -> 'timestamp') = 'number'
            THEN (entry ->> 'timestamp')::numeric > extract(epoch FROM now() - interval '12 hours')
          ELSE false
        END
    );
$$;

-- CREATE OR REPLACE keeps the grants; stated again so this file says who may call it.
REVOKE ALL ON FUNCTION public.is_strong_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_strong_admin() TO authenticated, service_role;
