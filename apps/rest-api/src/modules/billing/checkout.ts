import type { PlanPrice } from "@repo/supabase/queries/billing/billing";

export interface CheckoutDeps {
  getPrice: (lookupKey: string) => Promise<PlanPrice | null>;
  hasLiveSubscription: (userId: string, productId: string) => Promise<boolean>;
  getCustomerId: (userId: string) => Promise<string | null>;
  createCustomer: (user: { id: string; email: string | null; name: string | null }) => Promise<string>;
  saveCustomer: (userId: string, stripeCustomerId: string) => Promise<void>;
  createCheckout: (input: { customerId: string; priceId: string; userId: string }) => Promise<string>;
  createPortal: (customerId: string) => Promise<string>;
}

export type CheckoutResult =
  | { kind: "redirect"; url: string }
  | { kind: "unknown_price" }
  | { kind: "no_customer" };

async function ensureCustomer(
  deps: CheckoutDeps,
  user: { id: string; email: string | null; name: string | null },
): Promise<string> {
  const existing = await deps.getCustomerId(user.id);
  if (existing) return existing;
  const created = await deps.createCustomer(user);
  await deps.saveCustomer(user.id, created);
  return created;
}

/**
 * Where to send a user who picked a price: Stripe Checkout for a new
 * subscription, or the customer portal when they already pay for this product
 * (plan changes happen there, so nobody ends up with two subscriptions).
 */
export async function startCheckout(
  deps: CheckoutDeps,
  user: { id: string; email: string | null; name: string | null },
  lookupKey: string,
): Promise<CheckoutResult> {
  const price = await deps.getPrice(lookupKey);
  if (!price) return { kind: "unknown_price" };

  const customerId = await ensureCustomer(deps, user);
  if (await deps.hasLiveSubscription(user.id, price.productId)) {
    return { kind: "redirect", url: await deps.createPortal(customerId) };
  }
  return { kind: "redirect", url: await deps.createCheckout({ customerId, priceId: price.stripePriceId, userId: user.id }) };
}

/** The customer portal for a user who has paid before. */
export async function openPortal(deps: CheckoutDeps, userId: string): Promise<CheckoutResult> {
  const customerId = await deps.getCustomerId(userId);
  if (!customerId) return { kind: "no_customer" };
  return { kind: "redirect", url: await deps.createPortal(customerId) };
}
