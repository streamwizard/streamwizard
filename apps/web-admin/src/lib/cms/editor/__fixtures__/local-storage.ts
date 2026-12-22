/** Puts an empty localStorage on `window` and returns its rows. `onSet` can throw, as a full one does. */
export function installLocalStorage(onSet?: (key: string, value: string) => void): Map<string, string> {
  const rows = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      get length() {
        return rows.size;
      },
      key: (index: number) => [...rows.keys()][index] ?? null,
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => {
        onSet?.(key, value);
        rows.set(key, value);
      },
      removeItem: (key: string) => void rows.delete(key),
    },
  };
  return rows;
}

export function removeLocalStorage() {
  delete (globalThis as { window?: unknown }).window;
}
