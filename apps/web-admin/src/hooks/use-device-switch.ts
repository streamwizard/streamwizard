"use client";

import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
/** For a browser that blocks storage, or has no room: then the choice lasts as long as the page. */
const chosen = new Map<string, boolean>();

function read(key: string): boolean {
  if (chosen.has(key)) return chosen.get(key)!;
  try {
    return localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // Another tab.
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Something this device shows until someone turns it off here. */
export function useDeviceSwitch(key: string): [on: boolean, set: (on: boolean) => void] {
  const on = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => true,
  );
  const set = useCallback(
    (next: boolean) => {
      try {
        localStorage.setItem(key, next ? "on" : "off");
        chosen.delete(key);
      } catch {
        chosen.set(key, next);
      }
      for (const listener of listeners) listener();
    },
    [key],
  );
  return [on, set];
}
