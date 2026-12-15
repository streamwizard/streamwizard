import { describe, expect, test } from "bun:test";
import type { PlanPrice } from "@repo/supabase/queries/billing/billing";
import { type CheckoutDeps, openPortal, startCheckout } from "./checkout";

const price: PlanPrice = {
  stripePriceId: "price_1080",
  lookupKey: "cloud_obs_1080p_30_monthly",
  planId: "cloud_obs_1080p_30",
  productId: "cloud_obs",
  interval: "month",
  currency: "eur",
  unitAmount: 1500,
};
const user = { id: "user-1", email: "a@test.local", name: "A" };

function fakeDeps(overrides: Partial<CheckoutDeps> = {}) {
  const saved: Array<[string, string]> = [];
  const checkouts: Array<{ customerId: string; priceId: string; userId: string }> = [];
  const deps: CheckoutDeps = {
    getPrice: async (k) => (k === price.lookupKey ? price : null),
    hasLiveSubscription: async () => false,
    getCustomerId: async () => null,
    createCustomer: async () => "cus_new",
    saveCustomer: async (u, c) => void saved.push([u, c]),
    createCheckout: async (input) => {
      checkouts.push(input);
      return "https://checkout.test/session";
    },
    createPortal: async (c) => `https://portal.test/${c}`,
    ...overrides,
  };
  return { deps, saved, checkouts };
}

describe("startCheckout", () => {
  test("creates and saves a customer, then a checkout for the price", async () => {
    const { deps, saved, checkouts } = fakeDeps();
    expect(await startCheckout(deps, user, price.lookupKey)).toEqual({ kind: "redirect", url: "https://checkout.test/session" });
    expect(saved).toEqual([["user-1", "cus_new"]]);
    expect(checkouts).toEqual([{ customerId: "cus_new", priceId: "price_1080", userId: "user-1" }]);
  });

  test("reuses an existing customer", async () => {
    const { deps, saved, checkouts } = fakeDeps({ getCustomerId: async () => "cus_old" });
    await startCheckout(deps, user, price.lookupKey);
    expect(saved).toHaveLength(0);
    expect(checkouts[0]?.customerId).toBe("cus_old");
  });

  test("someone who already pays for the product goes to the portal instead", async () => {
    const { deps, checkouts } = fakeDeps({ getCustomerId: async () => "cus_old", hasLiveSubscription: async () => true });
    expect(await startCheckout(deps, user, price.lookupKey)).toEqual({ kind: "redirect", url: "https://portal.test/cus_old" });
    expect(checkouts).toHaveLength(0);
  });

  test("an unknown or inactive price is refused before anything is created", async () => {
    const { deps, saved } = fakeDeps();
    expect(await startCheckout(deps, user, "nope")).toEqual({ kind: "unknown_price" });
    expect(saved).toHaveLength(0);
  });
});

describe("openPortal", () => {
  test("opens the portal for a customer", async () => {
    const { deps } = fakeDeps({ getCustomerId: async () => "cus_9" });
    expect(await openPortal(deps, "user-1")).toEqual({ kind: "redirect", url: "https://portal.test/cus_9" });
  });

  test("a user who never paid has no portal", async () => {
    const { deps } = fakeDeps();
    expect(await openPortal(deps, "user-1")).toEqual({ kind: "no_customer" });
  });
});
