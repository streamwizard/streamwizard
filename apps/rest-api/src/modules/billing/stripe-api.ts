import Stripe from "stripe";

/** A Stripe API client for the secret key in env. */
export function createStripeClient(secretKey: string): Stripe {
  return new Stripe(secretKey, { appInfo: { name: "StreamWizard" }, maxNetworkRetries: 2 });
}

/** A Stripe-hosted Checkout page for one plan price. */
export async function createSubscriptionCheckout(
  stripe: Stripe,
  input: { customerId: string; priceId: string; userId: string; successUrl: string; cancelUrl: string },
): Promise<string> {
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: input.customerId,
    line_items: [{ price: input.priceId, quantity: 1 }],
    client_reference_id: input.userId,
    subscription_data: { metadata: { user_id: input.userId } },
    allow_promotion_codes: true,
    billing_address_collection: "auto",
    customer_update: { address: "auto", name: "auto" },
    tax_id_collection: { enabled: true },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  });
  if (!session.url) throw new Error("Stripe returned a checkout session without a url");
  return session.url;
}

/** A customer portal session: change plan, cancel, update card, invoices. */
export async function createPortalSession(stripe: Stripe, customerId: string, returnUrl: string): Promise<string> {
  const session = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
  return session.url;
}

/** The Stripe customer for one of our users. */
export async function createCustomer(
  stripe: Stripe,
  user: { id: string; email: string | null; name: string | null },
): Promise<string> {
  const customer = await stripe.customers.create(
    { email: user.email ?? undefined, name: user.name ?? undefined, metadata: { user_id: user.id } },
    // Two quick clicks must not make two customers.
    { idempotencyKey: `customer-${user.id}` },
  );
  return customer.id;
}
