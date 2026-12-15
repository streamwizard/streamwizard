"use client";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { useState } from "react";
import { BillingButton } from "@/components/billing/billing-button";

type PlanWithPrices = {
  id: string;
  name: string;
  prices: { lookupKey: string; interval: "month" | "year"; currency: string; unitAmount: number }[];
};

function formatPrice(unitAmount: number, currency: string) {
  return new Intl.NumberFormat("en-NL", { style: "currency", currency: currency.toUpperCase() }).format(unitAmount / 100);
}

/** The plans of one product with a monthly/yearly switch; each plan goes to Stripe Checkout. */
export function PlanPicker({ plans }: { plans: PlanWithPrices[] }) {
  const hasYearly = plans.some((plan) => plan.prices.some((p) => p.interval === "year"));
  const [interval, setInterval] = useState<"month" | "year">("month");

  return (
    <div className="w-full space-y-4">
      {hasYearly ? (
        <div className="flex justify-center gap-2">
          {(["month", "year"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setInterval(value)}
              className={`rounded-md px-3 py-1 text-sm ${interval === value ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
            >
              {value === "month" ? "Monthly" : "Yearly"}
            </button>
          ))}
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        {plans.map((plan) => {
          const price = plan.prices.find((p) => p.interval === interval);
          return (
            <Card key={plan.id}>
              <CardHeader>
                <CardTitle className="text-lg">{plan.name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {price ? (
                  <>
                    <p className="text-2xl font-semibold">
                      {formatPrice(price.unitAmount, price.currency)}
                      <span className="text-sm font-normal text-muted-foreground">/{interval === "month" ? "month" : "year"}</span>
                    </p>
                    <BillingButton lookupKey={price.lookupKey}>Choose {plan.name}</BillingButton>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">Not available {interval === "month" ? "monthly" : "yearly"}.</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
