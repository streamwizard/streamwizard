"use client";
import { Button } from "@repo/ui/components/ui/button";
import { useState, useTransition } from "react";
import { openBillingPortal, startCheckout } from "@/actions/billing/billing";

/** Sends the user to Stripe: Checkout for `lookupKey`, or the customer portal without one. */
export function BillingButton({
  lookupKey,
  children,
  variant = "default",
}: {
  lookupKey?: string;
  children: React.ReactNode;
  variant?: "default" | "outline";
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-2">
      <Button
        className="w-full"
        variant={variant}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = lookupKey ? await startCheckout(lookupKey) : await openBillingPortal();
            if (result?.error) setError(result.error);
          })
        }
      >
        {pending ? "Opening Stripe…" : children}
      </Button>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
