import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import { mapStripeStatus, subscriptionIdOfEvent, toSubscriptionSnapshot } from "./subscriptions";

function item(o: { priceId: string; usage?: "licensed" | "metered"; periodEnd?: number }) {
  return { price: { id: o.priceId, recurring: { usage_type: o.usage ?? "licensed" } }, current_period_end: o.periodEnd ?? 1_800_000_000 };
}

function subscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    trial_end: null,
    items: { data: [item({ priceId: "price_plan" })] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

describe("mapStripeStatus", () => {
  test("keeps the statuses we share", () => {
    for (const s of ["active", "trialing", "past_due", "canceled"] as const) expect(mapStripeStatus(s)).toBe(s);
  });

  test("gives no access for unpaid, incomplete and paused", () => {
    for (const s of ["unpaid", "incomplete", "incomplete_expired", "paused"] as const) expect(mapStripeStatus(s)).toBe("inactive");
  });
});

describe("toSubscriptionSnapshot", () => {
  test("reads the plan price and period end from the licensed item, not the metered one", () => {
    const snap = toSubscriptionSnapshot(
      subscription({ items: { data: [item({ priceId: "price_bw", usage: "metered", periodEnd: 1 }), item({ priceId: "price_plan" })] } }),
    );
    expect(snap?.stripePriceId).toBe("price_plan");
    expect(snap?.currentPeriodEnd?.getTime()).toBe(1_800_000_000_000);
  });

  test("returns null without a licensed price", () => {
    expect(toSubscriptionSnapshot(subscription({ items: { data: [item({ priceId: "p", usage: "metered" })] } }))).toBeNull();
  });

  test("an expanded customer gives its id", () => {
    expect(toSubscriptionSnapshot(subscription({ customer: { id: "cus_x" } }))?.stripeCustomerId).toBe("cus_x");
  });

  test("a set cancel date counts as cancelling", () => {
    expect(toSubscriptionSnapshot(subscription({ cancel_at: 1_900_000_000 }))?.cancelAtPeriodEnd).toBe(true);
    expect(toSubscriptionSnapshot(subscription())?.cancelAtPeriodEnd).toBe(false);
  });
});

describe("subscriptionIdOfEvent", () => {
  const event = (type: string, object: unknown) => ({ type, data: { object } }) as unknown as Stripe.Event;

  test("subscription events give the subscription id", () => {
    expect(subscriptionIdOfEvent(event("customer.subscription.updated", { object: "subscription", id: "sub_9" }))).toBe("sub_9");
  });

  test("a completed checkout gives its subscription, a one-off checkout nothing", () => {
    expect(subscriptionIdOfEvent(event("checkout.session.completed", { object: "checkout.session", subscription: "sub_7" }))).toBe("sub_7");
    expect(subscriptionIdOfEvent(event("checkout.session.completed", { object: "checkout.session", subscription: null }))).toBeNull();
  });

  test("other events are ignored", () => {
    expect(subscriptionIdOfEvent(event("invoice.paid", { object: "invoice", id: "in_1" }))).toBeNull();
  });
});
