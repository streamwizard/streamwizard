"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Loads the page again when the streamer comes back to this tab: chat went on while they were in another one. `everyMinute`: also while they look at it. */
export function RefreshOnReturn({ everyMinute = false }: { everyMinute?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", refresh);
    const interval = everyMinute ? setInterval(refresh, 60_000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(interval);
    };
  }, [router, everyMinute]);
  return null;
}
