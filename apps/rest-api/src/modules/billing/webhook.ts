import type Stripe from "stripe";
import type { StripeSubscriptionSync } from "@repo/supabase/queries/billing/billing";
import { subscriptionIdOfEvent, toSubscriptionSnapshot } from "@/modules/billing/subscriptions";

export interface StripeWebhookDeps {
  /** False when this event was already handled (a Stripe retry). */
  beginEvent: (event: { id: string; type: string; livemode: boolean }) => Promise<boolean>;
  finishEvent: (eventId: string, failure: string | null) => Promise<void>;
  retrieveSubscription: (id: string) => Promise<Stripe.Subscription>;
  userIdForCustomer: (stripeCustomerId: string) => Promise<string | null>;
  syncSubscription: (sub: StripeSubscriptionSync) => Promise<string>;
}

export type WebhookOutcome = "ignored" | "duplicate" | "synced" | "skipped";

/**
 * Handles one verified Stripe event. Subscription events re-read the
 * subscription from Stripe and store its current state, so out-of-order or
 * retried events end in the same place. Throws when storing fails, so the
 * route answers 500 and Stripe retries.
 */
export async function handleStripeEvent(deps: StripeWebhookDeps, event: Stripe.Event): Promise<WebhookOutcome> {
  const subscriptionId = subscriptionIdOfEvent(event);
  if (!subscriptionId) return "ignored";

  if (!(await deps.beginEvent({ id: event.id, type: event.type, livemode: event.livemode }))) return "duplicate";

  try {
    const outcome = await syncFromStripe(deps, subscriptionId);
    await deps.finishEvent(event.id, null);
    return outcome;
  } catch (error) {
    await deps.finishEvent(event.id, error instanceof Error ? error.message.slice(0, 500) : "failed");
    throw error;
  }
}

async function syncFromStripe(deps: StripeWebhookDeps, subscriptionId: string): Promise<WebhookOutcome> {
  const subscription = await deps.retrieveSubscription(subscriptionId);
  const snapshot = toSubscriptionSnapshot(subscription);
  if (!snapshot) return "skipped";

  // The customer row is written before checkout, so it is the source of truth
  // for whose subscription this is (not metadata a dashboard user could edit).
  const userId = await deps.userIdForCustomer(snapshot.stripeCustomerId);
  if (!userId) throw new Error(`No user for Stripe customer ${snapshot.stripeCustomerId}`);

  await deps.syncSubscription({
    userId,
    stripePriceId: snapshot.stripePriceId,
    stripeSubscriptionId: snapshot.stripeSubscriptionId,
    status: snapshot.status,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
    canceledAt: snapshot.canceledAt,
    trialEnd: snapshot.trialEnd,
  });
  return "synced";
}
