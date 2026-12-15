import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// Stripe billing state (20261215150000_stripe_billing_schema). Writes need the
// service role: rest-api's Stripe webhook and its checkout/portal routes, after
// the user is authenticated.

// ── Customers ────────────────────────────────────────────────────────────────

export async function getStripeCustomerId(client: DBClient, userId: string): Promise<string | null> {
  const { data, error } = await client
    .from("billing_customers")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data?.stripe_customer_id ?? null;
}

export async function getUserIdByStripeCustomer(client: DBClient, stripeCustomerId: string): Promise<string | null> {
  const { data, error } = await client
    .from("billing_customers")
    .select("user_id")
    .eq("stripe_customer_id", stripeCustomerId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

export async function saveStripeCustomer(client: DBClient, userId: string, stripeCustomerId: string): Promise<void> {
  const { error } = await client
    .from("billing_customers")
    .upsert({ user_id: userId, stripe_customer_id: stripeCustomerId }, { onConflict: "user_id" });
  if (error) throw error;
}

// ── Prices ───────────────────────────────────────────────────────────────────

export type PlanPrice = {
  stripePriceId: string;
  lookupKey: string;
  planId: string;
  productId: string;
  interval: "month" | "year";
  currency: string;
  unitAmount: number;
};

/** An active price by its lookup key (what the upgrade page sends), with its plan's product. */
export async function getActivePlanPriceByLookupKey(client: DBClient, lookupKey: string): Promise<PlanPrice | null> {
  const { data, error } = await client
    .from("plan_prices")
    .select("stripe_price_id, lookup_key, plan_id, billing_interval, currency, unit_amount, plans!inner(product_id, is_active)")
    .eq("lookup_key", lookupKey)
    .eq("is_active", true)
    .eq("plans.is_active", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const plan = Array.isArray(data.plans) ? data.plans[0] : data.plans;
  return {
    stripePriceId: data.stripe_price_id,
    lookupKey: data.lookup_key,
    planId: data.plan_id,
    productId: plan.product_id,
    interval: data.billing_interval as "month" | "year",
    currency: data.currency,
    unitAmount: data.unit_amount,
  };
}

/** Active plans of a product with their active prices, in plan order (the upgrade page). */
export async function listPlansWithPrices(client: DBClient, productId: string) {
  const { data, error } = await client
    .from("plans")
    .select("id, name, sort_order, plan_prices(lookup_key, billing_interval, currency, unit_amount, is_active)")
    .eq("product_id", productId)
    .eq("is_active", true)
    .order("sort_order");
  if (error) throw error;
  return (data ?? []).map((plan) => ({
    id: plan.id,
    name: plan.name,
    prices: (plan.plan_prices ?? [])
      .filter((p) => p.is_active)
      .map((p) => ({
        lookupKey: p.lookup_key,
        interval: p.billing_interval as "month" | "year",
        currency: p.currency,
        unitAmount: p.unit_amount,
      })),
  }));
}

// ── Subscriptions ────────────────────────────────────────────────────────────

/** Whether the user already has a live Stripe subscription for a product (they manage it in the portal). */
export async function hasLiveStripeSubscription(client: DBClient, userId: string, productId: string): Promise<boolean> {
  const { data, error } = await client
    .from("user_subscriptions")
    .select("id, plans!inner(product_id)")
    .eq("user_id", userId)
    .eq("plans.product_id", productId)
    .not("stripe_subscription_id", "is", null)
    .in("status", ["active", "trialing", "past_due"])
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

export type StripeSubscriptionSync = {
  userId: string;
  stripePriceId: string;
  stripeSubscriptionId: string;
  status: "active" | "trialing" | "past_due" | "canceled" | "inactive";
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  trialEnd: Date | null;
};

/** Stores one Stripe subscription's current state (sync_stripe_subscription). Returns the row id. */
export async function syncStripeSubscription(client: DBClient, sub: StripeSubscriptionSync): Promise<string> {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const { data, error } = await client.rpc("sync_stripe_subscription", {
    p_user_id: sub.userId,
    p_stripe_price_id: sub.stripePriceId,
    p_stripe_subscription_id: sub.stripeSubscriptionId,
    p_status: sub.status,
    p_current_period_end: iso(sub.currentPeriodEnd),
    p_cancel_at_period_end: sub.cancelAtPeriodEnd,
    p_canceled_at: iso(sub.canceledAt),
    p_trial_end: iso(sub.trialEnd),
  });
  if (error) throw error;
  return data as string;
}

// ── Webhook events ───────────────────────────────────────────────────────────

/**
 * Records a Stripe event before handling it. Returns false when the event was
 * already handled (a Stripe retry); an event that failed before is handled again.
 */
export async function beginStripeEvent(
  client: DBClient,
  event: { id: string; type: string; livemode: boolean },
): Promise<boolean> {
  const { error: insertError } = await client
    .from("stripe_webhook_events")
    .upsert({ id: event.id, type: event.type, livemode: event.livemode }, { onConflict: "id", ignoreDuplicates: true });
  if (insertError) throw insertError;
  const { data, error } = await client.from("stripe_webhook_events").select("processed_at").eq("id", event.id).single();
  if (error) throw error;
  return data.processed_at === null;
}

export async function finishStripeEvent(client: DBClient, eventId: string, failure: string | null): Promise<void> {
  const { error } = await client
    .from("stripe_webhook_events")
    .update(failure ? { error: failure } : { processed_at: new Date().toISOString(), error: null })
    .eq("id", eventId);
  if (error) throw error;
}

/** The user's Stripe subscription for a product, for the billing page (RLS: own rows). */
export async function getStripeSubscriptionForProduct(client: DBClient, userId: string, productId: string) {
  const { data, error } = await client
    .from("user_subscriptions")
    .select("status, current_period_end, cancel_at_period_end, trial_end, plans!inner(name, product_id)")
    .eq("user_id", userId)
    .eq("plans.product_id", productId)
    .not("stripe_subscription_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const plan = Array.isArray(data.plans) ? data.plans[0] : data.plans;
  return {
    status: data.status,
    planName: plan.name,
    currentPeriodEnd: data.current_period_end,
    cancelAtPeriodEnd: data.cancel_at_period_end,
    trialEnd: data.trial_end,
  };
}
