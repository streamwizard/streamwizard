"use client";

import { useEffect, useRef } from "react";
import { captureEvent, getPreviousPathname } from "@repo/posthog";
import { describeNotFound } from "@/lib/tracking/not-found";

/*
 * Sends `page_not_found` once per 404, with the dead path and where the link
 * to it was. Renders nothing. It goes through captureEvent, so it follows the
 * cookie choice like every other public-page event: nothing while the banner
 * is unanswered, cookieless and anonymous after a "no".
 */
export function NotFoundTracker() {
  // A ref, not a closure variable: a Strict Mode remount must not send twice.
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    const fullLoad = !entry || entry.name === window.location.href;
    captureEvent(
      "page_not_found",
      describeNotFound({
        href: window.location.href,
        referrer: document.referrer,
        fullLoad,
        previousPath: getPreviousPathname(window.location.pathname),
      }),
    );
  }, []);

  return null;
}
