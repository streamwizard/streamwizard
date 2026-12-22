"use client";

import { useHydrated } from "@/hooks/use-hydrated";
import { formatLocalTime, type TimeFormat } from "@/lib/local-time";
import { cn } from "@/lib/utils";

interface LocalTimeProps {
  iso: string;
  format?: TimeFormat;
  className?: string;
}

/**
 * A moment in the reader's own time zone. The server can't know that zone, so
 * the server render and the first client render both write the UTC time and
 * keep it invisible: it holds the space, and nobody reads a wrong time. Right
 * after hydration the local one takes its place. The shorter formats carry
 * the full time in their title.
 */
export function LocalTime({ iso, format = "full", className }: LocalTimeProps) {
  const hydrated = useHydrated();
  // "5m ago" depends on the clock, so both sides hold its space with the date.
  const text = hydrated
    ? formatLocalTime(iso, format)
    : formatLocalTime(iso, format === "relative" ? "monthDay" : format, { timeZone: "UTC" });
  return (
    <time
      dateTime={iso}
      title={hydrated && format !== "full" ? formatLocalTime(iso) : undefined}
      className={cn(className, !hydrated && "invisible") || undefined}
      // Browsers punctuate dates differently from the server ("2026, 09:05" or
      // "2026 at 09:05"). That only touches the invisible text.
      suppressHydrationWarning
    >
      {text}
    </time>
  );
}
