-- Every answer on marketing email is kept, not only the latest one.
--
-- marketing_consents holds one row per account: the current answer, with when
-- and where it was given and the wording the account saw. Saving a new answer
-- replaces that row. This table keeps each answer as its own row, so what an
-- account agreed to at any earlier time can still be shown (GDPR Art. 7(1))
-- after the answer changed.
--
-- * The database writes the rows: a trigger on marketing_consents appends one
--   for every answer saved there, whichever app saved it (the dashboard
--   prompt, Settings, an unsubscribe link).
-- * Rows are never changed afterwards.
-- * Kept as long as the account, and deleted with it, the same as the answer
--   itself (ON DELETE CASCADE from public.users).
--
-- Server only: RLS on, no policies, nothing granted to anon or authenticated.
-- The owner still reads their current answer from marketing_consents, and
-- gets every row of this table in "Download my data".

CREATE TABLE IF NOT EXISTS public.marketing_consent_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  email_opt_in boolean NOT NULL,
  -- Copied from marketing_consents, which checks the value.
  source text NOT NULL,
  wording_version text NOT NULL,
  answered_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketing_consent_events_user_id_answered_at_idx
  ON public.marketing_consent_events (user_id, answered_at);

ALTER TABLE public.marketing_consent_events OWNER TO "postgres";
ALTER TABLE public.marketing_consent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketing_consent_events FROM anon, authenticated;
GRANT ALL ON TABLE public.marketing_consent_events TO service_role;
REVOKE ALL ON SEQUENCE public.marketing_consent_events_id_seq FROM anon, authenticated;

-- Appends the answer that was just saved. Runs as the role that saved it (the
-- service role, the only writer of marketing_consents).
CREATE OR REPLACE FUNCTION public.record_marketing_consent_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- An update that changes nothing about the answer is not a new answer.
  IF TG_OP = 'UPDATE'
     AND (NEW.email_opt_in, NEW.source, NEW.wording_version, NEW.answered_at)
       IS NOT DISTINCT FROM (OLD.email_opt_in, OLD.source, OLD.wording_version, OLD.answered_at) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.marketing_consent_events (user_id, email_opt_in, source, wording_version, answered_at)
  VALUES (NEW.user_id, NEW.email_opt_in, NEW.source, NEW.wording_version, NEW.answered_at);
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.record_marketing_consent_event() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.record_marketing_consent_event() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER marketing_consents_record_event
  AFTER INSERT OR UPDATE ON public.marketing_consents
  FOR EACH ROW EXECUTE FUNCTION public.record_marketing_consent_event();

-- An answer on record stays as it was given.
CREATE OR REPLACE FUNCTION public.refuse_marketing_consent_event_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'marketing consent events are never changed' USING ERRCODE = 'P0001';
END;
$$;

ALTER FUNCTION public.refuse_marketing_consent_event_change() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.refuse_marketing_consent_event_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER marketing_consent_events_no_update
  BEFORE UPDATE ON public.marketing_consent_events
  FOR EACH ROW EXECUTE FUNCTION public.refuse_marketing_consent_event_change();

-- The answers on record today become the first row of each account's history.
INSERT INTO public.marketing_consent_events (user_id, email_opt_in, source, wording_version, answered_at)
SELECT c.user_id, c.email_opt_in, c.source, c.wording_version, c.answered_at
FROM public.marketing_consents c
WHERE NOT EXISTS (SELECT 1 FROM public.marketing_consent_events e WHERE e.user_id = c.user_id);
