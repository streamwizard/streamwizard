"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useReportUpToDate } from "@/hooks/use-up-to-date";
import { useRefreshInterval } from "@/providers/refresh-interval-context";

/** How long a new version of the page may take on top of the interval. */
const LATE_AFTER_MS = 15_000;

interface Props {
  /** The server's clock (ISO) while it rendered: tells one version of the page from the next. */
  renderedAt: string;
  /** False when the server couldn't read everything for this version. */
  complete?: boolean;
  /** A fixed pace, for a page that doesn't follow the header's refresh. */
  everyMs?: number;
}

/**
 * Re-renders the server page at the header's refresh interval, so its numbers
 * follow without a reload. Client state (sort, filters, open sections)
 * survives a router refresh. Skipped while the tab is hidden, and once right
 * away when it comes back. The router doesn't tell when a refresh fails, so a
 * page that gets no new version in time says "Not up to date".
 */
export function AutoRefresh({ renderedAt, complete = true, everyMs }: Props) {
  const router = useRouter();
  const { interval } = useRefreshInterval();
  const every = everyMs ?? interval;

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const timer = setInterval(refresh, every);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router, every]);

  // Which version went stale, so the next one is up to date by itself.
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setLate(renderedAt), every + LATE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [renderedAt, every]);
  useReportUpToDate(complete && late !== renderedAt);

  return null;
}
