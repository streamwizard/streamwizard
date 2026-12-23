export interface WorkLoopOptions {
  /** The wait between the end of one pass and the start of the next. */
  intervalMs: number;
  /**
   * One round of work. The signal aborts when the loop is stopped: a pass that
   * works through a list checks it between items and leaves the rest.
   */
  pass: (signal: AbortSignal) => Promise<void>;
  /** A pass that threw. The loop goes on after the usual wait. */
  onError: (error: unknown) => void;
}

export interface WorkLoop {
  /**
   * Starts the next pass now instead of after the wait. During a pass it asks
   * for one more straight after, unless that pass fails.
   */
  wake(): void;
  /** Ends the wait and resolves once the pass in progress has finished. */
  stop(): Promise<void>;
  /** Resolves when the loop has stopped. */
  readonly done: Promise<void>;
}

/**
 * Runs `pass` now and then again and again, never two at once, until `stop()`.
 * Stopping doesn't sit out the wait, so a shutdown is quick.
 */
export function startWorkLoop({ intervalMs, pass, onError }: WorkLoopOptions): WorkLoop {
  const stopping = new AbortController();
  let wakeRequested = false;
  let endWait: (() => void) | undefined;

  function wait(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(end, intervalMs);
      function end() {
        clearTimeout(timer);
        endWait = undefined;
        resolve();
      }
      endWait = end;
    });
  }

  async function run(): Promise<void> {
    while (!stopping.signal.aborted) {
      wakeRequested = false;
      let failed = false;
      try {
        await pass(stopping.signal);
      } catch (error) {
        failed = true;
        onError(error);
      }
      if (stopping.signal.aborted) return;
      // After a failure (database unreachable) always wait, or every wake-up
      // would retry straight away.
      if (failed || !wakeRequested) await wait();
    }
  }

  const done = run();
  return {
    done,
    wake() {
      wakeRequested = true;
      endWait?.();
    },
    stop() {
      stopping.abort();
      endWait?.();
      return done;
    },
  };
}
