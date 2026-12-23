-- Integration rows are written by the server only.
--
-- * integrations_twitch: the Twitch callback saves tokens and scopes with the
--   service role, and the token refresh and the hourly scope sweep are
--   services. Signed-in users keep reading their own row (without the token
--   columns); the column update grant and the update policy go.
-- * integrations: the parent row has nothing a user changes. It is written by
--   the sign-up trigger and link_discord_integration.
-- * integrations_discord: the dashboard unlinks through a server action that
--   takes back the Verified Member role first and then deletes the row with
--   the service role. Signed-in users keep reading their own row.
--
-- A policy for an action that is no longer granted goes with the grant.
-- Changes grants and policies only; no rows are read or written.

SET lock_timeout = '10s';

-- Revoking a table privilege also takes its column grants.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.integrations_twitch FROM authenticated;
DROP POLICY IF EXISTS "integrations_update" ON public.integrations_twitch;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.integrations FROM authenticated;
DROP POLICY IF EXISTS "integrations_update" ON public.integrations;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.integrations_discord FROM authenticated;
DROP POLICY IF EXISTS "integrations_update" ON public.integrations_discord;
DROP POLICY IF EXISTS "integrations_delete" ON public.integrations_discord;
