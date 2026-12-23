"use client";

import { useEffect } from "react";
import { retryDelayMs } from "@repo/ui/overlay";
import { LOAD_FAILED_ATTRIBUTE, reloadWhenBack } from "@/lib/overlay-reload";

/**
 * Stands in for an overlay that couldn't be loaded. Shows nothing, because it
 * sits on top of the stream, and reloads the page once the overlay loads again.
 */
export function OverlayReload() {
  useEffect(() => {
    console.warn("[overlay] couldn't load this overlay; reloading by itself once it's back");
    return reloadWhenBack(window.location.href, retryDelayMs(1), () => window.location.reload());
  }, []);

  return <div {...{ [LOAD_FAILED_ATTRIBUTE]: "true" }} />;
}
