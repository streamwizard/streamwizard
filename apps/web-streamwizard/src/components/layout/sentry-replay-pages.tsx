"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { enableSentryReplay } from "@/lib/tracking/sentry-replay";

/** Starts Sentry Replay again on the first page after one that isn't recorded. */
export function SentryReplayPages() {
  const pathname = usePathname();
  useEffect(() => void enableSentryReplay(), [pathname]);
  return null;
}
