// When to read what is on a page again, like a server's channels and roles. Kept apart from the hook
// so it can be tested without a browser.

/** Where something changes all the time, like the channels of a server, it is read no more often than this. */
export const MIN_GAP_MS = 5_000;

export interface WatchDeps {
  /** Gets what is there now. Never overlaps with itself. */
  ask(): Promise<void>;
  isVisible(): boolean;
  now?(): number;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(id: unknown): void;
}

export interface ChangeWatch {
  /** The bot says that something changed. */
  changed(): void;
  /** The live connection came up or went down. What changed while it was down, nobody told us. */
  connected(isUp: boolean): void;
  /** They went to another tab or window, for example to Discord. */
  left(): void;
  /** They are back. Browsers tell this twice, as focus and as visible: only the first one counts. */
  back(): void;
  stop(): void;
}

export function watchChanges({ ask, isVisible, now = Date.now, setTimer = (run, ms) => setTimeout(run, ms), clearTimer = (id) => clearTimeout(id as number) }: WatchDeps): ChangeWatch {
  let stopped = false;
  let away = false;
  let wasDropped = false;
  /** Asked for, but not now: they don't see the page, or the last time was a moment ago. */
  let wanted = false;
  let asking = false;
  let lastAsk = -Infinity;
  let timer: unknown = null;

  function next() {
    if (stopped || !wanted || asking || timer !== null || !isVisible()) return;
    const wait = lastAsk + MIN_GAP_MS - now();
    if (wait > 0) {
      timer = setTimer(() => {
        timer = null;
        next();
      }, wait);
      return;
    }
    wanted = false;
    asking = true;
    lastAsk = now();
    // The page keeps what it has when this fails, and asks again at the next change.
    void ask()
      .catch(() => {})
      .finally(() => {
        asking = false;
        next();
      });
  }

  function want() {
    wanted = true;
    next();
  }

  return {
    changed: want,
    connected(isUp) {
      if (!isUp) wasDropped = true;
      else if (wasDropped) {
        wasDropped = false;
        want();
      }
    },
    left() {
      away = true;
    },
    back() {
      if (!away || !isVisible()) return;
      away = false;
      want();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
