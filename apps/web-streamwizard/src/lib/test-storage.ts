/**
 * Gives a test a browser's two storages, each a plain map to look into. Call
 * `remove` in `afterAll`: bun runs every test file in one process, and a window
 * left behind makes later files think they're in a browser.
 */
export function installBrowserStorage() {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const asStorage = (rows: Map<string, string>) => ({
    get length() {
      return rows.size;
    },
    key: (index: number) => [...rows.keys()][index] ?? null,
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => void rows.set(key, value),
    removeItem: (key: string) => void rows.delete(key),
  });
  const scope = globalThis as { window?: unknown };
  scope.window = { localStorage: asStorage(local), sessionStorage: asStorage(session) };
  return { local, session, remove: () => void delete scope.window };
}
