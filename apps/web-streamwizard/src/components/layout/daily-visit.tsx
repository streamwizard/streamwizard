"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { reportVisit } from "@/lib/tracking/daily-visit";

/**
 * Reports the account's visit for today. A tab can stay open for days, so it
 * looks again on every page and when the tab comes back into view.
 */
export function DailyVisit({ userId }: { userId: string }) {
  const pathname = usePathname();

  useEffect(() => {
    const report = () => {
      if (document.visibilityState === "visible") reportVisit(userId, pathname);
    };
    report();
    document.addEventListener("visibilitychange", report);
    return () => document.removeEventListener("visibilitychange", report);
  }, [userId, pathname]);

  return null;
}
