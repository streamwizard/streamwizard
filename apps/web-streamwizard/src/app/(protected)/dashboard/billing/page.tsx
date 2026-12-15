import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { getStripeSubscriptionForProduct } from "@repo/supabase/queries/billing/billing";
import { CLOUD_OBS_PRODUCT_ID } from "@repo/supabase/queries/subscriptions/subscriptions";
import type { Metadata } from "next";
import Link from "next/link";
import { BillingButton } from "@/components/billing/billing-button";
import { getAuthContext } from "@/lib/auth";

export const metadata: Metadata = { title: "Billing" };

const STATUS_LABEL: Record<string, string> = {
  active: "Active",
  trialing: "Trial",
  past_due: "Payment overdue",
  canceled: "Canceled",
  inactive: "Inactive",
};

function formatDate(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : null;
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const { checkout } = await searchParams;
  const { supabase, user } = await getAuthContext();
  const subscription = await getStripeSubscriptionForProduct(supabase, user.id, CLOUD_OBS_PRODUCT_ID);
  const periodEnd = formatDate(subscription?.currentPeriodEnd ?? null);

  return (
    <div className="w-full max-w-2xl space-y-6">
      {checkout === "success" ? (
        <p className="rounded-md bg-muted p-3 text-sm">
          Thanks! Your payment went through. Your plan shows up here within a few seconds; refresh if it doesn't.
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Cloud OBS</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {subscription ? (
            <>
              <p>
                <span className="font-medium">{subscription.planName}</span> · {STATUS_LABEL[subscription.status] ?? subscription.status}
              </p>
              {periodEnd ? (
                <p className="text-sm text-muted-foreground">
                  {subscription.cancelAtPeriodEnd ? `Ends on ${periodEnd}.` : `Renews on ${periodEnd}.`}
                </p>
              ) : null}
              <BillingButton variant="outline">Manage billing</BillingButton>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">You don't have a paid plan.</p>
              <Link className="text-sm underline" href="/dashboard/upgrade?feature=cloud_obs">
                See plans
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
