import type Stripe from "stripe";

/** The statuses user_subscriptions accepts (its status check constraint). */
export type SubscriptionStatus = "active" | "trialing" | "past_due" | "canceled" | "inactive";

/**
 * Maps a Stripe subscription status onto ours.
 *
 * - `past_due`: a renewal failed and Stripe is retrying. Read-only access.
 * - `unpaid`, `incomplete`, `incomplete_expired`, `paused`: no access.
 */
export function mapStripeStatus(status: Stripe.Subscription.Status): SubscriptionStatus {
  switch (status) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
      return "past_due";
    case "canceled":
      return "canceled";
    default:
      return "inactive";
  }
}

/** What we store about one Stripe subscription. */
export interface SubscriptionSnapshot {
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  /** The licensed (flat) price: the plan. Metered prices on the same subscription are skipped. */
  stripePriceId: string;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  trialEnd: Date | null;
}

function fromUnix(seconds: number | null | undefined): Date | null {
  return typeof seconds === "number" ? new Date(seconds * 1000) : null;
}

/**
 * Reads the fields we store from a Stripe subscription. Null when it has no
 * licensed price (nothing to map to a plan).
 *
 * The period end lives on the subscription item since API version 2025-03-31.
 * A subscription set to cancel at a date (`cancel_at`) also counts as ending.
 */
export function toSubscriptionSnapshot(subscription: Stripe.Subscription): SubscriptionSnapshot | null {
  const planItem = subscription.items.data.find((item) => item.price.recurring?.usage_type !== "metered");
  if (!planItem) return null;

  const customer = subscription.customer;
  return {
    stripeSubscriptionId: subscription.id,
    stripeCustomerId: typeof customer === "string" ? customer : customer.id,
    stripePriceId: planItem.price.id,
    status: mapStripeStatus(subscription.status),
    currentPeriodEnd: fromUnix(planItem.current_period_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at !== null,
    canceledAt: fromUnix(subscription.canceled_at),
    trialEnd: fromUnix(subscription.trial_end),
  };
}

/** Webhook events that change a subscription; each is handled by re-reading it. */
const SUBSCRIPTION_EVENT_TYPES = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

/**
 * The subscription id an event is about, or null for events we don't handle
 * (and for checkout sessions that didn't create a subscription).
 */
export function subscriptionIdOfEvent(event: Stripe.Event): string | null {
  if (!SUBSCRIPTION_EVENT_TYPES.has(event.type)) return null;
  const object = event.data.object as { object?: string; id?: string; subscription?: string | { id: string } | null };
  if (object.object === "subscription") return object.id ?? null;
  if (object.object === "checkout.session") {
    const sub = object.subscription;
    if (!sub) return null;
    return typeof sub === "string" ? sub : sub.id;
  }
  return null;
}
