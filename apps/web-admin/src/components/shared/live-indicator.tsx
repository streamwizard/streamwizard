"use client";

import { useUpToDate } from "@/hooks/use-up-to-date";
import { REFRESH_OPTIONS, useRefreshInterval } from "@/providers/refresh-interval-context";
import { useTimeRange } from "@/providers/time-range-context";

/**
 * Whether the page's numbers are the newest, how often they refresh and over
 * which range. "Live" only while every request on the page works: with one
 * that fails it says "Not up to date" until the next one that works.
 */
export function LiveIndicator() {
  const { interval } = useRefreshInterval();
  const { range } = useTimeRange();
  const upToDate = useUpToDate();
  const cadence = REFRESH_OPTIONS.find((o) => o.value === interval)?.label ?? `${Math.round(interval / 1000)}s`;

  return (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {upToDate ? (
        <>
          <span className="relative flex h-2 w-2" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500/70 motion-reduce:hidden" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          <span className="font-medium text-foreground/80">Live</span>
        </>
      ) : (
        <>
          <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
          <span className="font-medium text-amber-600 dark:text-amber-400">Not up to date</span>
        </>
      )}
      <span aria-hidden="true">·</span>
      <span className="tabular-nums">{range.label.replace("Last ", "")}</span>
      <span aria-hidden="true">·</span>
      <span className="tabular-nums">every {cadence}</span>
    </div>
  );
}
