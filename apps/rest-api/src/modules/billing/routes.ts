import { reportError } from "@repo/sentry";
import type Stripe from "stripe";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type CheckoutDeps, openPortal, startCheckout } from "@/modules/billing/checkout";
import { checkoutBodySchema } from "@/modules/billing/schemas";
import { handleStripeEvent, type StripeWebhookDeps } from "@/modules/billing/webhook";
import { supabaseAuth } from "@/middleware/auth";

/**
 * POST /webhooks/stripe. Verifies the Stripe-Signature header against the raw
 * body, then stores the subscription the event is about. Answers 500 when
 * storing fails so Stripe retries; 404 when billing isn't configured.
 */
export function createStripeWebhookRoute(config: {
  stripe: Stripe;
  webhookSecret: string;
  deps: StripeWebhookDeps;
} | null) {
  const route = new Hono();

  route.post(
    "/",
    bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: "Payload too large" }, 413) }),
    async (c) => {
      if (!config) return c.json({ error: "Not found" }, 404);
      const signature = c.req.header("stripe-signature");
      if (!signature) return c.json({ error: "Missing signature" }, 400);

      const rawBody = await c.req.text();
      let event: Stripe.Event;
      try {
        event = await config.stripe.webhooks.constructEventAsync(rawBody, signature, config.webhookSecret);
      } catch {
        return c.json({ error: "Invalid signature" }, 400);
      }

      try {
        const outcome = await handleStripeEvent(config.deps, event);
        return c.json({ received: true, outcome });
      } catch (error) {
        reportError(error, "billing: stripe webhook", { eventType: event.type });
        return c.json({ error: "Webhook handling failed" }, 500);
      }
    },
  );

  return route;
}

/**
 * /api/billing, for the signed-in user (behind the /api/* Supabase middleware).
 *
 * - POST /checkout { lookupKey } → { url }: Stripe Checkout, or the portal when
 *   the user already pays for that product.
 * - POST /portal → { url }: the Stripe customer portal.
 *
 * The web app redirects the browser to `url`. 404 when billing isn't configured.
 */
export function createBillingRoutes(deps: CheckoutDeps | null) {
  const route = new Hono();
  route.use("*", supabaseAuth());

  const currentUser = (user: { id: string; email?: string; user_metadata?: Record<string, unknown> }) => {
    const meta = user.user_metadata ?? {};
    const name = typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : null;
    return { id: user.id, email: user.email ?? null, name };
  };

  route.post("/checkout", async (c) => {
    if (!deps) return c.json({ error: "Not found" }, 404);
    const user = c.get("user");
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Body must be JSON" }, 400);
    }
    const parsed = checkoutBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid plan" }, 400);

    try {
      const result = await startCheckout(deps, currentUser(user), parsed.data.lookupKey);
      if (result.kind === "unknown_price") return c.json({ error: "That plan isn't available" }, 404);
      if (result.kind === "no_customer") return c.json({ error: "No billing account yet" }, 404);
      return c.json({ url: result.url });
    } catch (error) {
      reportError(error, "billing: start checkout");
      return c.json({ error: "Couldn't start checkout. Try again in a minute." }, 502);
    }
  });

  route.post("/portal", async (c) => {
    if (!deps) return c.json({ error: "Not found" }, 404);
    const user = c.get("user");
    if (!user) return c.json({ error: "Unauthorized" }, 401);

    try {
      const result = await openPortal(deps, user.id);
      if (result.kind !== "redirect") return c.json({ error: "No billing account yet" }, 404);
      return c.json({ url: result.url });
    } catch (error) {
      reportError(error, "billing: open portal");
      return c.json({ error: "Couldn't open billing. Try again in a minute." }, 502);
    }
  });

  return route;
}
