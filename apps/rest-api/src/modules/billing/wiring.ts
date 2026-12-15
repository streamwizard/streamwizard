import { supabase } from "@repo/supabase";
import {
  beginStripeEvent,
  finishStripeEvent,
  getActivePlanPriceByLookupKey,
  getStripeCustomerId,
  getUserIdByStripeCustomer,
  hasLiveStripeSubscription,
  saveStripeCustomer,
  syncStripeSubscription,
} from "@repo/supabase/queries/billing/billing";
import { env } from "@/env";
import { createBillingRoutes, createStripeWebhookRoute } from "@/modules/billing/routes";
import {
  createCustomer,
  createPortalSession,
  createStripeClient,
  createSubscriptionCheckout,
} from "@/modules/billing/stripe-api";

// Live billing wiring. Everything is service role: the routes have already
// authenticated the user (or verified Stripe's signature) and pass its id.

const stripe = env.STRIPE_SECRET_KEY ? createStripeClient(env.STRIPE_SECRET_KEY) : null;
const webAppUrl = env.WEB_APP_URL?.replace(/\/$/, "");

/** POST /webhooks/stripe */
export const stripeWebhookRoutes = createStripeWebhookRoute(
  stripe && env.STRIPE_WEBHOOK_SECRET
    ? {
        stripe,
        webhookSecret: env.STRIPE_WEBHOOK_SECRET,
        deps: {
          beginEvent: (event) => beginStripeEvent(supabase, event),
          finishEvent: (id, failure) => finishStripeEvent(supabase, id, failure),
          retrieveSubscription: (id) => stripe.subscriptions.retrieve(id),
          userIdForCustomer: (customerId) => getUserIdByStripeCustomer(supabase, customerId),
          syncSubscription: (sub) => syncStripeSubscription(supabase, sub),
        },
      }
    : null,
);

/** /api/billing/checkout and /api/billing/portal */
export const billingRoutes = createBillingRoutes(
  stripe && webAppUrl
    ? {
        getPrice: (lookupKey) => getActivePlanPriceByLookupKey(supabase, lookupKey),
        hasLiveSubscription: (userId, productId) => hasLiveStripeSubscription(supabase, userId, productId),
        getCustomerId: (userId) => getStripeCustomerId(supabase, userId),
        createCustomer: (user) => createCustomer(stripe, user),
        saveCustomer: (userId, customerId) => saveStripeCustomer(supabase, userId, customerId),
        createCheckout: (input) =>
          createSubscriptionCheckout(stripe, {
            ...input,
            successUrl: `${webAppUrl}/dashboard/billing?checkout=success`,
            cancelUrl: `${webAppUrl}/dashboard/upgrade?checkout=canceled`,
          }),
        createPortal: (customerId) => createPortalSession(stripe, customerId, `${webAppUrl}/dashboard/billing`),
      }
    : null,
);
