-- A permanent ban covers every sign-in identity of the account.
--
-- banned_accounts keeps the Twitch id and the Discord id of the account's
-- channel and Discord link. An account can hold more identities than those
-- two rows show (a second Twitch or Discord identity, or one whose link row is
-- gone), so the ban record now also lists each identity the account has:
-- its provider and the id that provider gave it, nothing else.
--
-- * Recording a ban copies the account's identities (trigger on
--   banned_accounts, so every writer gets it).
-- * An identity written for an account that already has a ban record joins
--   that record.
-- * refuse_banned_identity also refuses an identity on the list, with the same
--   rule as before: the banned account itself may still write its own.
--
-- How long rows stay: exactly as long as the ban record. Lifting the ban
-- deletes the banned_accounts row and these rows go with it (ON DELETE
-- CASCADE). Deleting the account does not remove them: they hang off the ban
-- record, not off auth.users, and are what is left to refuse a new sign-up.
--
-- Service-role only: RLS on, no policies, nothing granted to anon or
-- authenticated. The triggers write the rows; no app code does.

-- Fail instead of queueing sign-ins behind a lock this migration can't get.
SET lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.banned_identities (
    ban_id uuid NOT NULL,
    provider text NOT NULL,
    -- The id the provider gave the account (auth.identities.provider_id).
    provider_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT banned_identities_pkey PRIMARY KEY (ban_id, provider, provider_id),
    CONSTRAINT banned_identities_ban_id_fkey FOREIGN KEY (ban_id)
        REFERENCES public.banned_accounts (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS banned_identities_provider_provider_id_idx
    ON public.banned_identities (provider, provider_id);

ALTER TABLE public.banned_identities OWNER TO "postgres";
ALTER TABLE public.banned_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.banned_identities FROM anon, authenticated;
GRANT ALL ON TABLE public.banned_identities TO service_role;

-- Copies the account's identities onto a new ban record. An identity whose id
-- is the account's own id (email sign-in) is left out: that id is never given
-- out again, so there is nothing to refuse.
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
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.copy_identities_to_ban() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.copy_identities_to_ban() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS banned_accounts_copy_identities ON public.banned_accounts;
CREATE TRIGGER banned_accounts_copy_identities
  AFTER INSERT ON public.banned_accounts
  FOR EACH ROW WHEN (NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION public.copy_identities_to_ban();

-- An identity written for an account that already has a ban record joins it.
CREATE OR REPLACE FUNCTION public.add_identity_to_ban()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.provider_id <> NEW.user_id::text THEN
    INSERT INTO public.banned_identities (ban_id, provider, provider_id)
    SELECT b.id, NEW.provider, NEW.provider_id
    FROM public.banned_accounts b
    WHERE b.user_id = NEW.user_id
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.add_identity_to_ban() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.add_identity_to_ban() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS add_identity_to_ban ON auth.identities;
CREATE TRIGGER add_identity_to_ban
  AFTER INSERT ON auth.identities
  FOR EACH ROW EXECUTE FUNCTION public.add_identity_to_ban();

-- Bans that already have a record and still have their account. A record
-- whose account is already deleted keeps the two ids it has.
INSERT INTO public.banned_identities (ban_id, provider, provider_id)
SELECT b.id, i.provider, i.provider_id
FROM public.banned_accounts b
JOIN auth.identities i ON i.user_id = b.user_id
WHERE i.provider_id <> i.user_id::text
ON CONFLICT DO NOTHING;

-- Refuses a sign-up or account link with a banned identity once the account
-- behind the ban is gone: the Twitch or Discord id on the ban record, or any
-- identity on its list. While the account still exists, the GoTrue ban already
-- refuses sign-in, and a re-link to the same account is allowed. GoTrue writes
-- the identity in the same transaction as a new user, so the exception rolls
-- the whole sign-up back. Body starts from 20261222143100.
CREATE OR REPLACE FUNCTION public.refuse_banned_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.provider = 'twitch' AND EXISTS (
    SELECT 1 FROM public.banned_accounts b
    WHERE b.twitch_user_id = NEW.provider_id
      AND b.user_id IS DISTINCT FROM NEW.user_id
  ) THEN
    RAISE EXCEPTION 'account banned' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provider = 'discord' AND EXISTS (
    SELECT 1 FROM public.banned_accounts b
    WHERE b.discord_user_id = NEW.provider_id
      AND b.user_id IS DISTINCT FROM NEW.user_id
  ) THEN
    RAISE EXCEPTION 'account banned' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.banned_identities bi
    JOIN public.banned_accounts b ON b.id = bi.ban_id
    WHERE bi.provider = NEW.provider
      AND bi.provider_id = NEW.provider_id
      AND b.user_id IS DISTINCT FROM NEW.user_id
  ) THEN
    RAISE EXCEPTION 'account banned' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.refuse_banned_identity() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refuse_banned_identity() FROM PUBLIC, anon, authenticated;
