import { describe, expect, test } from "bun:test";
import Stripe from "stripe";
import { createStripeWebhookRoute } from "./routes";
import type { StripeWebhookDeps } from "./webhook";

const secret = "whsec_test_secret";
const stripe = new Stripe("sk_test_dummy");

const deps: StripeWebhookDeps = {
  beginEvent: async () => true,
  finishEvent: async () => {},
  retrieveSubscription: async () => {
    throw new Error("not called for ignored events");
  },
  userIdForCustomer: async () => null,
  syncSubscription: async () => "row",
};

const payload = JSON.stringify({ id: "evt_1", object: "event", type: "invoice.paid", livemode: false, data: { object: { object: "invoice", id: "in_1" } } });

function post(route: ReturnType<typeof createStripeWebhookRoute>, headers: Record<string, string>) {
  return route.request("/", { method: "POST", body: payload, headers });
}

describe("POST /webhooks/stripe", () => {
  test("answers 404 when billing isn't configured", async () => {
    expect((await post(createStripeWebhookRoute(null), { "stripe-signature": "x" })).status).toBe(404);
  });

  test("refuses a missing or wrong signature", async () => {
    const route = createStripeWebhookRoute({ stripe, webhookSecret: secret, deps });
    expect((await post(route, {})).status).toBe(400);
    const forged = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: "whsec_other" });
    expect((await post(route, { "stripe-signature": forged })).status).toBe(400);
  });

  test("accepts a correctly signed event", async () => {
    const route = createStripeWebhookRoute({ stripe, webhookSecret: secret, deps });
    const signature = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
    const res = await post(route, { "stripe-signature": signature });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });
  });
});
