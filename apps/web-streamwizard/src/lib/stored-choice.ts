/**
 * A working preference, like how a list is sorted. It lives in localStorage
 * and follows the browser, not the data. Read it with `useSyncExternalStore`,
 * with the fallback as the server's value: the server and the first paint both
 * show the default, and the stored choice lands right after.
 */
export function storedChoice<T extends string>(storageKey: string, isChoice: (value: unknown) => value is T, fallback: T) {
  const listeners = new Set<() => void>();
  /** Last value chosen this session, for a browser that refuses localStorage. */
  let sessionChoice: T | null = null;

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      // Another tab changing the choice shows up here as a storage event.
      if (typeof window !== "undefined") window.addEventListener("storage", listener);
      return () => {
        listeners.delete(listener);
        if (typeof window !== "undefined") window.removeEventListener("storage", listener);
      };
    },
    read(): T {
      if (typeof window === "undefined") return fallback;
      try {
        const raw = window.localStorage.getItem(storageKey);
        return isChoice(raw) ? raw : fallback;
      } catch {
        return sessionChoice ?? fallback;
      }
    },
    save(choice: T): void {
      sessionChoice = choice;
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(storageKey, choice);
        } catch {
          // Still used for this visit, just forgotten on the next one.
        }
      }
      for (const listener of listeners) listener();
    },
  };
}
