"use server";
import { reportError } from "@repo/sentry";
import { redirect } from "next/navigation";
import { z } from "zod";
import { tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";

const lookupKeySchema = z.string().regex(/^[a-z0-9_]{1,100}$/);
const billingResponseSchema = z.object({ url: z.string().url().optional(), error: z.string().optional() });

type BillingActionResult = { error: string };

/**
 * Asks rest-api for a Stripe-hosted page (Checkout or the customer portal) as
 * the signed-in user, then sends the browser there. Only returns on failure.
 */
async function redirectToStripe(path: "/api/billing/checkout" | "/api/billing/portal", body?: unknown): Promise<BillingActionResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Sign in again to continue." };

  // tryAuthContext has checked the session with getUser; this only reads its
  // access token, which rest-api verifies again.
  const {
    data: { session },
  } = await ctx.supabase.auth.getSession();

  let url: string | undefined;
  try {
    const res = await fetch(`${env.STREAMWIZARD_API_URL}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    const parsed = billingResponseSchema.safeParse(await res.json().catch(() => ({})));
    const data = parsed.success ? parsed.data : {};
    if (!res.ok || !data.url) {
      if (res.status >= 500) reportError(new Error(`billing ${path} answered ${res.status}`), "actions/billing");
      return { error: res.status === 404 ? "Billing isn't available right now." : "Couldn't reach billing. Try again in a minute." };
    }
    url = data.url;
  } catch (error) {
    reportError(error, "actions/billing");
    return { error: "Couldn't reach billing. Try again in a minute." };
  }

  // Only ever send the browser to Stripe.
  if (new URL(url).hostname !== "checkout.stripe.com" && new URL(url).hostname !== "billing.stripe.com") {
    reportError(new Error("billing returned a non-Stripe url"), "actions/billing");
    return { error: "Couldn't reach billing. Try again in a minute." };
  }
  redirect(url);
}

/** Stripe Checkout for a plan price (or the portal when the user already pays for that product). */
export async function startCheckout(lookupKey: string): Promise<BillingActionResult> {
  const parsed = lookupKeySchema.safeParse(lookupKey);
  if (!parsed.success) return { error: "That plan isn't available." };
  return redirectToStripe("/api/billing/checkout", { lookupKey: parsed.data });
}

/** The Stripe customer portal: change plan, cancel, update card, invoices. */
export async function openBillingPortal(): Promise<BillingActionResult> {
  return redirectToStripe("/api/billing/portal");
}
