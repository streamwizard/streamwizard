"use client";

import { useEffect } from "react";
import { Button } from "@repo/ui/components/ui/button";

/** Any page that fails to load, a failed sign-in check included. */
export default function PageError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    // One with a digest comes from the server, which reported it already.
    if (error.digest) return;
    // Loaded on use: every public page ships this boundary.
    void import("@repo/sentry").then(({ reportError }) => reportError(error, "page.render"));
  }, [error]);

  return (
    <main role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-4 px-4 text-center">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">This page didn&apos;t load</h1>
        <p className="text-muted-foreground text-sm">Something broke on our end. Try again in a moment.</p>
      </div>
      <Button onClick={() => retry()}>Try again</Button>
    </main>
  );
}
