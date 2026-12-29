"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Loads the values again when the streamer comes back to this tab: chat counted on while they were in another one. */
export function RefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [router]);
  return null;
}
