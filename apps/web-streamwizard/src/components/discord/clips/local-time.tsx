"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};
const show = (at: string, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", ...options });

/** A moment on the reader's own clock. The server doesn't know that clock, so its page says which one it used. */
export function LocalTime({ at }: { at: string }) {
  const text = useSyncExternalStore(
    never,
    () => show(at, {}),
    () => `${show(at, { timeZone: "UTC" })} UTC`,
  );
  return <time dateTime={at}>{text}</time>;
}
