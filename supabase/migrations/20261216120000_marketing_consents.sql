-- Whether an account agreed to marketing email (product news, tips, offers),
-- with when and where it answered, so the consent can be shown later
-- (GDPR Art. 7(1)). One row per account, written once the account answers
-- the dashboard prompt or changes the setting. No row: never asked, so no
-- marketing email.
--
-- Service email about the account itself ("finish setting up your overlay")
-- does not depend on this.
--
-- The owner reads their own row. Only the service role writes, so the time,
-- source and wording version are set by the server and not by the browser.

CREATE TABLE IF NOT EXISTS public.marketing_consents (
  user_id uuid PRIMARY KEY REFERENCES public.users (id) ON DELETE CASCADE,
  email_opt_in boolean NOT NULL,
  -- Where the current answer was given. email_unsubscribe: the unsubscribe
  -- link in an email, reported by PostHog to rest-api.
  source text NOT NULL CONSTRAINT marketing_consents_source_check
    CHECK (source IN ('dashboard_prompt', 'settings', 'email_unsubscribe')),
  -- Which wording the account saw (the copy lives in the web app, keyed by
  -- this version), so a later copy change can't rewrite what was agreed to.
  wording_version text NOT NULL,
  answered_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.marketing_consents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketing_consents FROM anon, authenticated;
GRANT SELECT ON TABLE public.marketing_consents TO authenticated;

DROP POLICY IF EXISTS "marketing_consents_select_own" ON public.marketing_consents;
CREATE POLICY "marketing_consents_select_own" ON public.marketing_consents
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
