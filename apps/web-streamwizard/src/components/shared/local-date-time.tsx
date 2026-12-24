"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

const FORMAT: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

/**
 * A moment in the reader's own time zone: "3 Mar, 14:05". The server doesn't
 * know that zone, so its text is the UTC time and says so, until the browser
 * takes over.
 */
export function LocalDateTime({ iso, withYear = false }: { iso: string; withYear?: boolean }) {
  const text = (timeZone?: string) =>
    new Date(iso).toLocaleString("en-GB", { ...FORMAT, ...(withYear && { year: "numeric" }), timeZone });
  const shown = useSyncExternalStore(
    noSubscribe,
    () => text(),
    () => `${text("UTC")} UTC`,
  );
  return <time dateTime={iso}>{shown}</time>;
}
