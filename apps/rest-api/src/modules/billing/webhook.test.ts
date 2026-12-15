import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import type { StripeSubscriptionSync } from "@repo/supabase/queries/billing/billing";
import { handleStripeEvent, type StripeWebhookDeps } from "./webhook";

const subscription = {
  id: "sub_1",
  customer: "cus_1",
  status: "active",
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  trial_end: null,
  items: { data: [{ price: { id: "price_plan", recurring: { usage_type: "licensed" } }, current_period_end: 1_800_000_000 }] },
} as unknown as Stripe.Subscription;

function event(type: string, object: unknown, id = "evt_1"): Stripe.Event {
  return { id, type, livemode: false, data: { object } } as unknown as Stripe.Event;
}

function fakeDeps(overrides: Partial<StripeWebhookDeps> = {}) {
  const synced: StripeSubscriptionSync[] = [];
  const finished: Array<[string, string | null]> = [];
  const deps: StripeWebhookDeps = {
    beginEvent: async () => true,
    finishEvent: async (id, failure) => void finished.push([id, failure]),
    retrieveSubscription: async () => subscription,
    userIdForCustomer: async (c) => (c === "cus_1" ? "user-1" : null),
    syncSubscription: async (sub) => {
      synced.push(sub);
      return "row-1";
    },
    ...overrides,
  };
  return { deps, synced, finished };
}

describe("handleStripeEvent", () => {
  test("stores the subscription a checkout created, for the customer's user", async () => {
    const { deps, synced, finished } = fakeDeps();
    const outcome = await handleStripeEvent(deps, event("checkout.session.completed", { object: "checkout.session", subscription: "sub_1" }));
    expect(outcome).toBe("synced");
    expect(synced[0]).toMatchObject({ userId: "user-1", stripePriceId: "price_plan", stripeSubscriptionId: "sub_1", status: "active" });
    expect(finished).toEqual([["evt_1", null]]);
  });

  test("ignores events that aren't about a subscription", async () => {
    const { deps, synced } = fakeDeps();
    expect(await handleStripeEvent(deps, event("invoice.paid", { object: "invoice", id: "in_1" }))).toBe("ignored");
    expect(synced).toHaveLength(0);
  });

  test("a retried event that was handled is not stored again", async () => {
    const { deps, synced } = fakeDeps({ beginEvent: async () => false });
    expect(await handleStripeEvent(deps, event("customer.subscription.updated", { object: "subscription", id: "sub_1" }))).toBe("duplicate");
    expect(synced).toHaveLength(0);
  });

  test("an unknown customer fails the event so Stripe retries", async () => {
    const { deps, finished } = fakeDeps({ userIdForCustomer: async () => null });
    await expect(handleStripeEvent(deps, event("customer.subscription.updated", { object: "subscription", id: "sub_1" }))).rejects.toThrow();
    expect(finished[0]?.[1]).toContain("No user");
  });

  test("a storage error is recorded and rethrown", async () => {
    const { deps, finished } = fakeDeps({ syncSubscription: async () => Promise.reject(new Error("db down")) });
    await expect(handleStripeEvent(deps, event("customer.subscription.deleted", { object: "subscription", id: "sub_1" }))).rejects.toThrow("db down");
    expect(finished).toEqual([["evt_1", "db down"]]);
  });
});
