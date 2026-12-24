-- Which sign-in methods an account can have (auth.identities).
--
-- * An account is made with Twitch, and has one Twitch account.
-- * Discord is added to an account that has Twitch.
-- * An address Discord hasn't confirmed is not kept. A new Discord sign-in
--   with the account's own address is refused until Discord has confirmed it.
-- * An account that began with Discord gets its Twitch account when both have
--   the same confirmed address.
-- * An account with Twitch or Discord has no separate email sign-in: its
--   address comes from Twitch.
-- * A Twitch account that was added to an account later and isn't its channel
--   signs in only with an address the account has confirmed elsewhere.
--
-- Accounts keep the sign-in methods they have: no row is added or removed.
--
-- Where a rule is checked decides what the user gets to read. When the INSERT
-- itself fails, Supabase Auth answers "Error creating identity". An error at
-- the end of its transaction, or from its UPDATE at a later sign-in, reaches
-- the app's callback as error_description. The texts there are fixed words
-- the web app knows: second_twitch_account, other_sign_in_method and
-- unverified_address.
--
-- Like the other triggers on this table: security definer and owned by
-- postgres, because Supabase Auth writes it with its own role.

-- Fail instead of queueing sign-ins behind a lock this migration can't get.
SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- Before a sign-in method is added.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_new_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email text := lower(NEW.identity_data->>'email');
BEGIN
  IF NEW.provider = 'discord' THEN
    IF NOT EXISTS (
      SELECT 1 FROM auth.identities i WHERE i.user_id = NEW.user_id AND i.provider = 'twitch'
    ) THEN
      RAISE EXCEPTION 'accounts are made with Twitch' USING ERRCODE = 'P0001';
    END IF;

    -- check_new_identity_at_commit refuses it. This is the last place that sees
    -- the address: drop_unverified_address, the next trigger by name, takes it off.
    IF NEW.identity_data->>'email_verified' IS DISTINCT FROM 'true' AND (
      EXISTS (SELECT 1 FROM auth.users a WHERE a.id = NEW.user_id AND lower(a.email) = v_email)
      OR EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = NEW.user_id AND i.email = v_email)
    ) THEN
      NEW.identity_data := NEW.identity_data || '{"refused": "unverified_address"}';
    END IF;
  ELSIF NEW.provider = 'email' AND EXISTS (
    SELECT 1 FROM auth.identities i WHERE i.user_id = NEW.user_id AND i.provider IN ('twitch', 'discord')
  ) THEN
    RAISE EXCEPTION 'the address of this account comes from Twitch' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.check_new_identity() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.check_new_identity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS check_new_identity ON auth.identities;
CREATE TRIGGER check_new_identity
  BEFORE INSERT ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider IN ('discord', 'email'))
  EXECUTE FUNCTION public.check_new_identity();

-- ---------------------------------------------------------------------------
-- An address Discord hasn't confirmed is not kept, at sign-in either.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drop_unverified_address()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.identity_data := NEW.identity_data - 'email';
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.drop_unverified_address() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.drop_unverified_address() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS drop_unverified_address ON auth.identities;
CREATE TRIGGER drop_unverified_address
  BEFORE INSERT OR UPDATE OF identity_data ON auth.identities
  FOR EACH ROW
  WHEN (NEW.provider = 'discord' AND NEW.identity_data->>'email_verified' IS DISTINCT FROM 'true')
  EXECUTE FUNCTION public.drop_unverified_address();

-- ---------------------------------------------------------------------------
-- At the end of the transaction that added one, when the account is what this
-- sign-in makes of it. Supabase Auth takes the other methods off an account
-- nobody has confirmed yet, so those don't count.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_new_identity_at_commit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.identity_data ? 'refused' THEN
    RAISE EXCEPTION '%', NEW.identity_data->>'refused' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE i.user_id = NEW.user_id AND i.provider = 'twitch' AND i.provider_id <> NEW.provider_id
  ) OR EXISTS (
    SELECT 1 FROM public.integrations_twitch t
    WHERE t.user_id = NEW.user_id AND t.twitch_user_id <> NEW.provider_id
  ) THEN
    RAISE EXCEPTION 'second_twitch_account' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.identities i WHERE i.user_id = NEW.user_id AND i.provider <> 'twitch'
  ) AND NOT EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE i.user_id = NEW.user_id AND i.provider = 'discord'
      AND i.identity_data->>'email_verified' = 'true' AND i.email = lower(NEW.identity_data->>'email')
  ) THEN
    RAISE EXCEPTION 'other_sign_in_method' USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.check_new_identity_at_commit() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.check_new_identity_at_commit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS check_new_identity_at_commit ON auth.identities;
CREATE CONSTRAINT TRIGGER check_new_identity_at_commit
  AFTER INSERT ON auth.identities
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.provider = 'twitch' OR NEW.identity_data ? 'refused')
  EXECUTE FUNCTION public.check_new_identity_at_commit();

-- ---------------------------------------------------------------------------
-- Every Twitch sign-in. Body starts from 20261222160000; the check on UPDATE
-- is new.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_twitch_identity_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- GoTrue refuses the sign-in of a banned account; never rebuild it here.
  IF EXISTS (SELECT 1 FROM auth.users a WHERE a.id = NEW.user_id AND a.banned_until > now()) THEN
    RETURN NEW;
  END IF;

  -- Added to the account later (at a sign-up, both rows are made in one go),
  -- not its channel, and its address isn't one the account has confirmed
  -- elsewhere. A new identity is checked at the end of its transaction.
  IF TG_OP = 'UPDATE' AND NOT EXISTS (
    SELECT 1 FROM public.integrations_twitch t
    WHERE t.user_id = NEW.user_id AND t.twitch_user_id = NEW.provider_id
  ) AND EXISTS (
    SELECT 1 FROM auth.users a
    WHERE a.id = NEW.user_id AND NEW.created_at > a.created_at + interval '1 second'
  ) AND NOT EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE i.user_id = NEW.user_id AND i.id <> NEW.id AND i.provider IN ('twitch', 'discord')
      AND i.identity_data->>'email_verified' = 'true' AND i.email = lower(NEW.identity_data->>'email')
  ) THEN
    RAISE EXCEPTION 'other_sign_in_method' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.upsert_user_row(NEW.user_id);
  IF NOT public.insert_twitch_integration(NEW.user_id, NEW.identity_data) THEN
    -- Logged once at sign-up (user.twitch_conflict); not again on every sign-in.
    RAISE WARNING 'handle_twitch_identity_update: Twitch id % held by another account',
      NEW.identity_data->>'provider_id';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_twitch_identity_update() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.handle_twitch_identity_update() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The same for the Discord rows that are there: an address Discord hasn't
-- confirmed comes off, as at the next Discord sign-in. Nothing else on them
-- changes.
-- ---------------------------------------------------------------------------
UPDATE auth.identities
SET identity_data = identity_data - 'email'
WHERE provider = 'discord'
  AND identity_data->>'email_verified' IS DISTINCT FROM 'true'
  AND identity_data ? 'email';

RESET lock_timeout;
