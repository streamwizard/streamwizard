-- Stripe billing schema.
--
-- Products and plans stay StreamWizard's own catalog (plans.limits drives what
-- an instance gets); each plan points at its Stripe product. Prices, customers
-- and subscription state get tables that model how Stripe actually works:
--
--   billing_customers       one Stripe customer per user
--   plan_prices             every Stripe price a plan can be bought with
--                           (monthly, yearly, later other currencies)
--   user_subscriptions      one row per Stripe subscription or admin grant,
--                           now with the price, interval and cancel state
--   stripe_webhook_events   processed event ids, so a retried webhook is a no-op
--   billing_usage_reports   metered usage (Cloud OBS bandwidth) sent to Stripe
--
-- The old single-value columns plans.stripe_price_id and
-- user_subscriptions.stripe_customer_id are dropped (if still there): nothing
-- reads them, and they can't hold a monthly and a yearly price or survive a
-- user with several subscriptions.
--
-- Webhook writes use the service role. Users can read their own billing rows;
-- admins (strong session) can read everything.

-- ── 1. Old columns ─────────────────────────────────────────────────────────
ALTER TABLE public.plans DROP COLUMN IF EXISTS stripe_price_id;
ALTER TABLE public.user_subscriptions DROP COLUMN IF EXISTS stripe_customer_id;

-- ── 2. Plans: link to the Stripe product ───────────────────────────────────
-- Each plan is its own Stripe product (Cloud OBS 720p30, 1080p30, ...), so the
-- customer portal can offer switching between them.
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS stripe_product_id text;

CREATE UNIQUE INDEX IF NOT EXISTS plans_stripe_product_id_key
  ON public.plans (stripe_product_id);

-- ── 3. billing_customers ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.billing_customers (
  user_id            uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_customers_stripe_customer_id_key UNIQUE (stripe_customer_id)
);

ALTER TABLE public.billing_customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_customers FROM anon, authenticated;
GRANT SELECT ON public.billing_customers TO authenticated;

CREATE POLICY "users read own billing customer"
  ON public.billing_customers FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY "admins read billing customers"
  ON public.billing_customers FOR SELECT TO authenticated
  USING (public.is_strong_admin());

CREATE OR REPLACE TRIGGER billing_customers_updated_at
  BEFORE UPDATE ON public.billing_customers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 4. plan_prices ─────────────────────────────────────────────────────────
-- Catalog data, readable by everyone signed in (the pricing and upgrade UI).
-- lookup_key matches the Stripe price's lookup key, so code can ask for
-- "cloud_obs_1080p_30_yearly" instead of hard-coding a price id per env.
CREATE TABLE IF NOT EXISTS public.plan_prices (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id           text NOT NULL REFERENCES public.plans (id) ON DELETE CASCADE,
  stripe_price_id   text NOT NULL,
  lookup_key        text NOT NULL,
  billing_interval  text NOT NULL CHECK (billing_interval IN ('month', 'year')),
  currency          text NOT NULL DEFAULT 'eur' CHECK (currency ~ '^[a-z]{3}$'),
  unit_amount       integer NOT NULL CHECK (unit_amount >= 0),
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_prices_stripe_price_id_key UNIQUE (stripe_price_id),
  CONSTRAINT plan_prices_lookup_key_key UNIQUE (lookup_key)
);

CREATE INDEX IF NOT EXISTS plan_prices_plan_id_idx ON public.plan_prices (plan_id);

ALTER TABLE public.plan_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plan_prices FROM anon, authenticated;
GRANT SELECT ON public.plan_prices TO authenticated;

CREATE POLICY "plan prices are readable"
  ON public.plan_prices FOR SELECT TO authenticated
  USING (true);

CREATE OR REPLACE TRIGGER plan_prices_updated_at
  BEFORE UPDATE ON public.plan_prices
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 5. user_subscriptions: Stripe state ────────────────────────────────────
-- stripe_subscription_id stays (unique). A Stripe-backed row also records the
-- price it is on and whether it ends at period end, so the UI can say
-- "ends on 3 March" and plan switches are traceable to a price.
ALTER TABLE public.user_subscriptions
  ADD COLUMN IF NOT EXISTS plan_price_id        uuid REFERENCES public.plan_prices (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS canceled_at          timestamptz,
  ADD COLUMN IF NOT EXISTS trial_end            timestamptz;

CREATE INDEX IF NOT EXISTS user_subscriptions_plan_price_id_idx
  ON public.user_subscriptions (plan_price_id);

-- A row is either an admin grant or a Stripe subscription, never both.
ALTER TABLE public.user_subscriptions
  DROP CONSTRAINT IF EXISTS user_subscriptions_source_check;
ALTER TABLE public.user_subscriptions
  ADD CONSTRAINT user_subscriptions_source_check
  CHECK (NOT (granted_by IS NOT NULL AND stripe_subscription_id IS NOT NULL));

CREATE OR REPLACE TRIGGER user_subscriptions_updated_at
  BEFORE UPDATE ON public.user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ── 6. stripe_webhook_events ───────────────────────────────────────────────
-- Service role only. The handler inserts the event id first; a conflict means
-- Stripe retried an event that was already handled.
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  id           text PRIMARY KEY,
  type         text NOT NULL,
  livemode     boolean NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error        text
);

CREATE INDEX IF NOT EXISTS stripe_webhook_events_received_at_idx
  ON public.stripe_webhook_events (received_at);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stripe_webhook_events FROM anon, authenticated;

-- ── 7. billing_usage_reports ───────────────────────────────────────────────
-- Metered usage sent to a Stripe billing meter. identifier is the meter
-- event's idempotency identifier, so a job that runs twice for the same
-- window doesn't bill twice. Service role writes; users read their own.
CREATE TABLE IF NOT EXISTS public.billing_usage_reports (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  event_name    text NOT NULL,
  identifier    text NOT NULL,
  value         numeric(14, 3) NOT NULL CHECK (value >= 0),
  window_start  timestamptz NOT NULL,
  window_end    timestamptz NOT NULL,
  reported_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_usage_reports_identifier_key UNIQUE (identifier),
  CONSTRAINT billing_usage_reports_window_check CHECK (window_end > window_start)
);

CREATE INDEX IF NOT EXISTS billing_usage_reports_user_id_idx
  ON public.billing_usage_reports (user_id, window_start);

ALTER TABLE public.billing_usage_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_usage_reports FROM anon, authenticated;
GRANT SELECT ON public.billing_usage_reports TO authenticated;

CREATE POLICY "users read own usage reports"
  ON public.billing_usage_reports FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY "admins read usage reports"
  ON public.billing_usage_reports FOR SELECT TO authenticated
  USING (public.is_strong_admin());

-- ── 8. sync_stripe_subscription ────────────────────────────────────────────
-- Writes the current state of one Stripe subscription into user_subscriptions.
-- The webhook re-reads the subscription from Stripe on every event and calls
-- this, so event order doesn't matter.
--
-- user_subscriptions keeps one row per (user, plan). A Stripe subscription
-- keeps its row id when it switches plan, so obs_instances.subscription_id
-- still points at it. A leftover non-live row for the new plan is removed to
-- make room; a live admin grant for that plan is never touched (raises).
--
-- Service role only: it writes any user's billing state.
CREATE OR REPLACE FUNCTION public.sync_stripe_subscription(
  p_user_id                uuid,
  p_stripe_price_id        text,
  p_stripe_subscription_id text,
  p_status                 text,
  p_current_period_end     timestamptz,
  p_cancel_at_period_end   boolean,
  p_canceled_at            timestamptz,
  p_trial_end              timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_price    public.plan_prices;
  v_existing public.user_subscriptions;
  v_other    public.user_subscriptions;
  v_id       uuid;
BEGIN
  SELECT * INTO v_price FROM public.plan_prices WHERE stripe_price_id = p_stripe_price_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Stripe price %', p_stripe_price_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_existing FROM public.user_subscriptions
  WHERE stripe_subscription_id = p_stripe_subscription_id
  FOR UPDATE;

  IF FOUND AND v_existing.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Stripe subscription % belongs to another user', p_stripe_subscription_id USING ERRCODE = '23514';
  END IF;

  -- The row that already holds (user, plan), if it isn't this subscription's.
  SELECT * INTO v_other FROM public.user_subscriptions
  WHERE user_id = p_user_id
    AND plan_id = v_price.plan_id
    AND stripe_subscription_id IS DISTINCT FROM p_stripe_subscription_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_other.granted_by IS NOT NULL AND v_other.status NOT IN ('canceled', 'inactive') THEN
      RAISE EXCEPTION 'user % has a live admin grant for plan %', p_user_id, v_price.plan_id USING ERRCODE = '23505';
    END IF;
    IF v_existing.id IS NULL THEN
      -- First time we see this subscription: take over the old row.
      v_existing := v_other;
    ELSE
      -- Plan switch onto a plan with a leftover row: drop the leftover.
      DELETE FROM public.user_subscriptions WHERE id = v_other.id;
    END IF;
  END IF;

  IF v_existing.id IS NULL THEN
    INSERT INTO public.user_subscriptions (
      user_id, plan_id, plan_price_id, status, stripe_subscription_id,
      current_period_end, cancel_at_period_end, canceled_at, trial_end
    ) VALUES (
      p_user_id, v_price.plan_id, v_price.id, p_status, p_stripe_subscription_id,
      p_current_period_end, p_cancel_at_period_end, p_canceled_at, p_trial_end
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.user_subscriptions SET
      plan_id                = v_price.plan_id,
      plan_price_id          = v_price.id,
      status                 = p_status,
      stripe_subscription_id = p_stripe_subscription_id,
      current_period_end     = p_current_period_end,
      cancel_at_period_end   = p_cancel_at_period_end,
      canceled_at            = p_canceled_at,
      trial_end              = p_trial_end,
      granted_by             = NULL,
      grant_note             = NULL
    WHERE id = v_existing.id
    RETURNING id INTO v_id;
  END IF;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_stripe_subscription(uuid, text, text, text, timestamptz, boolean, timestamptz, timestamptz)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_stripe_subscription(uuid, text, text, text, timestamptz, boolean, timestamptz, timestamptz)
  TO service_role;
