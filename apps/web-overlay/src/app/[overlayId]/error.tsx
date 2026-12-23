"use client";

import { useEffect } from "react";
import { reportError } from "@repo/sentry";
import { retryDelayMs } from "@repo/ui/overlay";
import { countCrash, reloadWhenBack } from "@/lib/overlay-reload";

/**
 * An overlay that crashed shows nothing, so the stream under it stays visible,
 * and reloads by itself. One that keeps crashing waits longer each time.
 */
export default function OverlayError({ error }: { error: unknown }) {
  useEffect(() => {
    const crashes = countCrash(window.sessionStorage);
    // One report per run of crashes. One with a digest comes from the server,
    // which reported it already.
    const reported = error instanceof Error && "digest" in error && error.digest;
    if (crashes === 1 && !reported) reportError(error, "overlay.render");
    console.warn(`[overlay] crashed (${crashes} in a row), reloading`, error);
    return reloadWhenBack(window.location.href, retryDelayMs(crashes), () => window.location.reload());
  }, [error]);

  return null;
}
