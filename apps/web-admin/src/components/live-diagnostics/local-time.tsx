"use client";

import { useSyncExternalStore } from "react";

// Every time on the Live diagnostics pages (SWIRL-506), in the viewer's own
// time zone, with the full UTC time on hover. The server renders UTC (it
// can't know the zone); the browser swaps in local time right after
// hydration, without a mismatch. The time-zone note has a button that shows
// every time in UTC instead, for anyone who can't hover.

const noop = () => () => {};
const useInBrowser = () => useSyncExternalStore(noop, () => true, () => false);

// "Show in UTC", shared by every time on the page.
let showUtc = false;
const utcListeners = new Set<() => void>();
const subscribeUtc = (listener: () => void) => {
  utcListeners.add(listener);
  return () => utcListeners.delete(listener);
};
const setShowUtc = (value: boolean) => {
  showUtc = value;
  utcListeners.forEach((l) => l());
};
const useShowUtc = () => useSyncExternalStore(subscribeUtc, () => showUtc, () => false);

const FORMATS = {
  datetime: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  seconds: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" },
  long: { dateStyle: "medium", timeStyle: "short" },
  time: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
  clock: { hour: "2-digit", minute: "2-digit" },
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
  const utc = useShowUtc();
  const local = inBrowser && !utc;
  const date = new Date(ms ?? Date.parse(iso ?? ""));
  if (!Number.isFinite(date.getTime())) return <span className={className}>Unknown time</span>;
  const text = formatter(format, !local).format(date);
  return (
    <time dateTime={date.toISOString()} title={utcTitle(date)} className={className}>
      {text}
    </time>
  );
}

/** "Times in your time zone (CET). Hover a time for UTC." with a button to show every time in UTC. Once per page. */
export function TimeZoneNote({ className }: { className?: string }) {
  const inBrowser = useInBrowser();
  const utc = useShowUtc();
  const zone = inBrowser
    ? (new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "local")
    : "UTC";
  return (
    <p className={className ?? "flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"}>
      <span aria-live="polite">{inBrowser && !utc ? `Times in your time zone (${zone}). Hover a time for UTC.` : "Times in UTC."}</span>
      {inBrowser && (
        <button
          type="button"
          onClick={() => setShowUtc(!utc)}
          className="min-h-11 rounded underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none md:min-h-0"
        >
          {utc ? `Show in ${zone}` : "Show in UTC"}
        </button>
      )}
    </p>
  );
}
