"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// At most once every 10 s, however often the window is focused.
const MIN_GAP_MS = 10_000;

/**
 * Re-reads the page's server data when the streamer comes back to this tab,
 * so a step done elsewhere (joining the Discord, OBS loading the overlay)
 * ticks off without a manual reload.
 */
export function RefreshOnFocus() {
  const router = useRouter();

  useEffect(() => {
    let last = 0;
    function onFocus() {
      if (document.visibilityState !== "visible" || Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      router.refresh();
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [router]);

  return null;
}
