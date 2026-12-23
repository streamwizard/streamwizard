-- A Twitch identity added to an account that already exists (linked from a
-- signed-in session, or matched to the account by the auth server) gets its
-- channel row right away. Until now the row was written at sign-up (from
-- auth.users) and on every later Twitch sign-in (the identity UPDATE), so an
-- account that gained its Twitch identity after sign-up had no channel until
-- it signed in with Twitch a second time.
--
-- Same function as the sign-in trigger (handle_twitch_identity_update,
-- 20261222160000), unchanged:
--   * a banned account is left alone;
--   * a Twitch id another account already holds is not taken over, the link
--     itself is not refused;
--   * an account that already has a channel keeps it when a second Twitch
--     identity is added.
-- At sign-up the row already exists by the time the auth server writes the
-- identity, so this only confirms it. refuse_banned_identity (BEFORE INSERT)
-- still runs first.

SET lock_timeout = '10s';

CREATE OR REPLACE TRIGGER on_auth_twitch_identity_created
  AFTER INSERT ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider = 'twitch')
  EXECUTE FUNCTION public.handle_twitch_identity_update();

RESET lock_timeout;
