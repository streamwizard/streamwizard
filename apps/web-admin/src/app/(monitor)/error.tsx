"use client";

import { useEffect } from "react";
import { Button } from "@repo/ui";
import { reportError } from "@repo/sentry";

/** A page that breaks keeps the sidebar and header around it, so there is a way on. */
export default function MonitorError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // One with a digest comes from the server, which reported it already.
    if (error instanceof Error && "digest" in error && error.digest) return;
    reportError(error, "page.render");
  }, [error]);

  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-start gap-4 py-16">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">This page didn&apos;t load</h1>
        <p className="text-sm text-muted-foreground">
          Something went wrong on our side. Try again, or pick another page from the menu.
        </p>
      </div>
      <Button onClick={() => retry()}>Try again</Button>
    </div>
  );
}
