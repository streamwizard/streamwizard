"use client";

import { Button } from "@repo/ui";
import { useEffect } from "react";

type DashboardErrorProps = { error: Error & { digest?: string }; reset(): void };

/** A dashboard page that couldn't load: the sidebar stays, and trying again or going elsewhere both work. */
export default function DashboardError({ error, reset }: DashboardErrorProps) {
  useEffect(() => {
    import("@sentry/nextjs").then(({ captureException }) => captureException(error));
  }, [error]);

  return (
    <div className="flex min-h-[60dvh] w-full flex-col items-center justify-center gap-4 text-center" role="alert">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">This page didn&apos;t load</h1>
        <p className="text-muted-foreground text-sm">Something went wrong on our side. Nothing you saved is lost.</p>
      </div>
      <Button type="button" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
