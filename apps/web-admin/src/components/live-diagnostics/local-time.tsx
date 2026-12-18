"use client";

import { useSyncExternalStore } from "react";

// Every time on the Live diagnostics pages (SWIRL-506), in the viewer's own
// time zone, with the full UTC time on hover. The server renders UTC (it
// can't know the zone); the browser swaps in local time right after
// hydration, without a mismatch.

const noop = () => () => {};
const useInBrowser = () => useSyncExternalStore(noop, () => true, () => false);

const FORMATS = {
  datetime: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  seconds: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" },
  long: { dateStyle: "medium", timeStyle: "short" },
  time: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

export type TimeFormat = keyof typeof FORMATS;

// One formatter per format and zone: a timeline can hold thousands of times.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(format: TimeFormat, utc: boolean): Intl.DateTimeFormat {
  const key = `${format}:${utc}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat("en-GB", { ...FORMATS[format], timeZone: utc ? "UTC" : undefined })));
  return f;
}

const utcTitle = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;

export function LocalTime({ ms, iso, format = "datetime", className }: { ms?: number; iso?: string; format?: TimeFormat; className?: string }) {
  const inBrowser = useInBrowser();
  const date = new Date(ms ?? Date.parse(iso ?? ""));
  if (!Number.isFinite(date.getTime())) return <span className={className}>Unknown time</span>;
  const text = formatter(format, !inBrowser).format(date);
  return (
    <time dateTime={date.toISOString()} title={utcTitle(date)} className={className}>
      {text}
    </time>
  );
}

/** "Times in your time zone (CET). Hover a time for UTC." Once per section. */
export function TimeZoneNote({ className }: { className?: string }) {
  const inBrowser = useInBrowser();
  const zone = inBrowser
    ? (new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "local")
    : "UTC";
  return (
    <p className={className ?? "text-xs text-muted-foreground"}>
      {inBrowser ? `Times in your time zone (${zone}).` : "Times in UTC."} Hover a time for UTC.
    </p>
  );
}
