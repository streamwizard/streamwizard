-- Permanent bans keep only what the ban needs (GDPR review, F29; Art. 5(1)(c)
-- and 5(1)(e)). Until now a ban kept the whole account forever so the GoTrue
-- ban would hold.
--
-- A permanent ban writes one row here: the Twitch id, the Discord id, the
-- reason and the date. 90 days after the ban (time for an appeal) rest-api's
-- banned-account purge deletes the account with the normal account deletion,
-- and the auth delete sets user_id to NULL. The row then is all that's left,
-- and the triggers below refuse a new sign-up or Discord link with those ids.
--
-- Temporary bans don't get a row: they keep the account until the ban ends.
-- Unbanning deletes the row, purged or not.
--
-- Service-role only: RLS on, no policies, nothing granted to anon or
-- authenticated. web-admin and rest-api reach it with the service role.

CREATE TABLE IF NOT EXISTS public.banned_accounts (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    -- The account while it still exists; NULL once the purge has deleted it.
    user_id uuid,
    twitch_user_id text,
    discord_user_id text,
    reason text NOT NULL,
    banned_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT banned_accounts_pkey PRIMARY KEY (id),
    CONSTRAINT banned_accounts_user_id_fkey FOREIGN KEY (user_id)
        REFERENCES auth.users (id) ON DELETE SET NULL,
    CONSTRAINT banned_accounts_reason_check CHECK (char_length(reason) BETWEEN 1 AND 500)
);

CREATE UNIQUE INDEX IF NOT EXISTS banned_accounts_user_id_key
    ON public.banned_accounts (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS banned_accounts_twitch_user_id_idx
    ON public.banned_accounts (twitch_user_id) WHERE twitch_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS banned_accounts_discord_user_id_idx
    ON public.banned_accounts (discord_user_id) WHERE discord_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS banned_accounts_due_idx
    ON public.banned_accounts (banned_at) WHERE user_id IS NOT NULL;

ALTER TABLE public.banned_accounts OWNER TO "postgres";
ALTER TABLE public.banned_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.banned_accounts FROM anon, authenticated;
GRANT ALL ON TABLE public.banned_accounts TO service_role;

-- Bans made before this migration: every one was permanent (web-admin only
-- offers that), and the note on app_metadata has the reason and the date.
INSERT INTO public.banned_accounts (user_id, twitch_user_id, discord_user_id, reason, banned_at)
SELECT
    u.id,
    (SELECT it.twitch_user_id FROM public.integrations_twitch it WHERE it.user_id = u.id),
    (SELECT idc.discord_user_id FROM public.integrations_discord idc WHERE idc.user_id = u.id),
    left(COALESCE(NULLIF(btrim(u.raw_app_meta_data->'ban'->>'reason'), ''), 'Banned before reasons were kept'), 500),
    COALESCE(
        CASE WHEN (u.raw_app_meta_data->'ban'->>'at') ~ '^\d{4}-\d{2}-\d{2}T'
             THEN (u.raw_app_meta_data->'ban'->>'at')::timestamptz END,
        now()
    )
FROM auth.users u
WHERE u.banned_until > now() + interval '10 years'
  AND u.raw_app_meta_data ? 'ban'
  AND NOT EXISTS (SELECT 1 FROM public.banned_accounts b WHERE b.user_id = u.id);

-- Refuses a sign-up or account link with a banned Twitch or Discord id once
-- the account behind the ban is gone. While it still exists, the GoTrue ban
-- already refuses sign-in, and a re-link to the same account is allowed.
-- GoTrue writes the identity in the same transaction as a new user, so the
-- exception rolls the whole sign-up back.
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

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.refuse_banned_identity() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refuse_banned_identity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refuse_banned_identity ON auth.identities;
CREATE TRIGGER refuse_banned_identity
  BEFORE INSERT OR UPDATE OF provider_id, user_id ON auth.identities
  FOR EACH ROW EXECUTE FUNCTION public.refuse_banned_identity();
