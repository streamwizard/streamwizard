-- An account's channel is its integrations_twitch row, and that row belongs
-- with the Twitch sign-in it was made from: the row is what the channel
-- policies check (user_owns_channel), the identity is what signs the streamer
-- in to it.
--
-- The Twitch identity an account's channel row was made from stays on the
-- account for as long as the row does. Removing it is refused. Still allowed:
--   * deleting the account (the identity goes with its auth user);
--   * removing a Twitch identity that is not the account's channel (a second
--     Twitch identity linked later), or one on an account without a channel
--     row;
--   * removing any other provider's identity (Discord unlink is unchanged).
--
-- Rows are not read or changed here: the rule applies to removals from now on.

SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.refuse_channel_identity_unlink()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM public.integrations_twitch t
       WHERE t.user_id = OLD.user_id AND t.twitch_user_id = OLD.provider_id
     )
     -- Gone already when the identity is removed as part of its account.
     AND EXISTS (SELECT 1 FROM auth.users a WHERE a.id = OLD.user_id)
  THEN
    RAISE EXCEPTION 'the Twitch identity of the account''s channel cannot be removed'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN OLD;
END;
$$;

ALTER FUNCTION public.refuse_channel_identity_unlink() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refuse_channel_identity_unlink() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refuse_channel_identity_unlink ON auth.identities;
CREATE TRIGGER refuse_channel_identity_unlink
  BEFORE DELETE ON auth.identities
  FOR EACH ROW
  WHEN (OLD.provider = 'twitch')
  EXECUTE FUNCTION public.refuse_channel_identity_unlink();

RESET lock_timeout;
