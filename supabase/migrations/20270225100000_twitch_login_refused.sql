-- When Twitch refused an account's stored login for good (the password was
-- changed, or StreamWizard was disconnected there), so the dashboard can ask
-- the streamer to reconnect. @repo/twitch-api sets it when a token refresh is
-- refused.
--
-- A trigger clears it, not the code that saves tokens: whoever stores another
-- refresh token (a sign-in, a refresh that worked, an app of the previous
-- release) ends the refusal with it.

SET lock_timeout = '10s';

ALTER TABLE public.integrations_twitch ADD COLUMN IF NOT EXISTS login_refused_at timestamptz;

COMMENT ON COLUMN public.integrations_twitch.login_refused_at IS
  'When Twitch refused the stored refresh token; null while the login works. Cleared by a trigger when another refresh token is stored';

GRANT SELECT (login_refused_at) ON TABLE public.integrations_twitch TO authenticated;

CREATE OR REPLACE FUNCTION public.clear_twitch_login_refused()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.login_refused_at := NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_twitch_login_refused() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER integrations_twitch_clear_login_refused
  BEFORE UPDATE OF refresh_token_ciphertext ON public.integrations_twitch
  FOR EACH ROW
  WHEN (NEW.refresh_token_ciphertext IS NOT NULL
    AND NEW.refresh_token_ciphertext IS DISTINCT FROM OLD.refresh_token_ciphertext)
  EXECUTE FUNCTION public.clear_twitch_login_refused();

RESET lock_timeout;
