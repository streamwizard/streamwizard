/*
 * Adds up things that happen too often for an event each, like chat commands
 * and workflow runs. Every five minutes the caller sends one event per kind,
 * with the count. The totals stay exact; only the timing is coarse.
 */

const WINDOW_MS = 5 * 60_000;
const CHECK_MS = 60_000;
// Far more open windows than there are kinds to count. Past it, something is
// feeding this garbage and the oldest window is sent early.
const MAX_OPEN_WINDOWS = 5000;

/** `T` says what is counted, as plain JSON: uses with the same values (in the same order) are added together. */
export function createEventCounter<T extends object>(options: {
  /** Handles its own errors: one that throws stops the windows after it. */
  send: (counted: T & { count: number }) => void | Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const open = new Map<string, { what: T; count: number; sendAt: number }>();

  async function close(key: string) {
    const window = open.get(key);
    if (!window) return;
    open.delete(key);
    await options.send({ ...window.what, count: window.count });
  }

  /** Sends every window whose five minutes are up; all of them when `everything` is set (on shutdown, or they are lost). */
  async function flush(everything = false): Promise<void> {
    const due = [...open].filter(([, window]) => everything || window.sendAt <= now()).map(([key]) => key);
    for (const key of due) await close(key);
  }

  return {
    record(what: T): void {
      const key = JSON.stringify(what);
      const existing = open.get(key);
      if (existing) {
        existing.count++;
        return;
      }
      if (open.size >= MAX_OPEN_WINDOWS) {
        const oldest = open.keys().next();
        if (!oldest.done) void close(oldest.value);
      }
      open.set(key, { what, count: 1, sendAt: now() + WINDOW_MS });
    },
    flush,
    /** One timer for the whole counter. unref'd: it must never be what keeps the process alive. */
    start(): void {
      setInterval(() => void flush(), CHECK_MS).unref?.();
    },
    get openWindows(): number {
      return open.size;
    },
  };
}
