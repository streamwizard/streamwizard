"use client";

import { useEffect, useSyncExternalStore } from "react";

// What this page shows but couldn't refresh the last time it tried. Whatever
// loads new numbers reports here (use-poll.ts, auto-refresh.tsx), and the
// header and the LiveIndicator read it, so "Live" is never next to old numbers.
const behind = new Set<object>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Says whether what this component shows is the newest there is, for as long as it is on the page. */
export function useReportUpToDate(upToDate: boolean) {
  useEffect(() => {
    if (upToDate) return;
    const source = {};
    behind.add(source);
    changed();
    return () => {
      behind.delete(source);
      changed();
    };
  }, [upToDate]);
}

/** False while something on this page couldn't be refreshed. */
export function useUpToDate(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => behind.size === 0,
    () => true,
  );
}
