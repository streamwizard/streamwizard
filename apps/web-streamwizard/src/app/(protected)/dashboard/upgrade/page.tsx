import { createClient } from "@repo/supabase/next/server";
import { listPlansWithPrices } from "@repo/supabase/queries/billing/billing";
import { CLOUD_OBS_PRODUCT_ID, getProductName } from "@repo/supabase/queries/subscriptions/subscriptions";
import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { PlanPicker } from "@/components/billing/plan-picker";

export const metadata: Metadata = { title: "Upgrade" };

export default async function UpgradePage({
  searchParams,
}: {
  searchParams: Promise<{ feature?: string; checkout?: string }>;
}) {
  const { feature, checkout } = await searchParams;
  const supabase = await createClient();

  const productId = feature ?? CLOUD_OBS_PRODUCT_ID;
  const [productName, plans] = await Promise.all([getProductName(supabase, productId), listPlansWithPrices(supabase, productId)]);
  const buyable = plans.filter((plan) => plan.prices.length > 0);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-4xl flex-col items-center justify-center gap-6 px-4 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
        <Lock className="h-7 w-7 text-muted-foreground" />
      </div>
      <div className="max-w-md space-y-2">
        <h1 className="text-2xl font-semibold">
          {productName ? `${productName} needs a subscription` : "Subscription required"}
        </h1>
        <p className="text-muted-foreground">
          {buyable.length > 0
            ? "Pick a plan. Payment happens on Stripe, and you can change or cancel any time."
            : "This feature is part of a paid plan that isn't on sale yet. Reach out if you need access."}
        </p>
        {checkout === "canceled" ? <p className="text-sm text-muted-foreground">Checkout was canceled. Nothing was charged.</p> : null}
      </div>
      {buyable.length > 0 ? <PlanPicker plans={buyable} /> : null}
    </div>
  );
}
