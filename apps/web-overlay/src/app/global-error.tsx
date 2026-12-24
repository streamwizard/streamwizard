"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/** Even the page's own frame crashed. Shows nothing: the overlay sits on top of the stream. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    if (process.env.NODE_ENV === "development") return;
    Sentry.captureException(error);
  }, [error]);

  return (
    <html>
      <body />
    </html>
  );
}
