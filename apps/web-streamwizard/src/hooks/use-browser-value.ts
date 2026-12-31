import { useState, useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * Something only the browser knows (`localStorage`, a cookie), read once when
 * the component appears: what another tab stores later doesn't change a page
 * that is open. The server, and the first render in the browser, use `onServer`.
 */
export function useBrowserValue<T>(read: () => T, onServer: T): T {
  const [readOnce] = useState(() => {
    let first: { value: T } | null = null;
    return () => (first ??= { value: read() }).value;
  });
  return useSyncExternalStore(never, readOnce, () => onServer);
}
