import { reportError } from "@repo/sentry";

/** What index.ts starts and shutdown stops. */
export interface Job {
  readonly name: string;
  start(): void;
  /** Stops the timers and resolves once nothing of the job is running any more. */
  stop(): Promise<void>;
}

interface IntervalJobOptions<Result, Input> {
  /** For the log. */
  name: string;
  /** Lets the process settle before the first pass. */
  firstDelayMs: number;
  intervalMs: number;
  /**
   * One pass. The signal aborts when the job is stopped: a pass that works
   * through a list checks it between items and leaves the rest to a later pass.
   */
  pass: (signal: AbortSignal, input?: Input) => Promise<Result>;
  /** After a pass that didn't throw, usually to log what it did. */
  onDone?: (result: Result) => void | Promise<void>;
  /** The Sentry context of a pass that throws. */
  errorContext: string;
}

export interface IntervalJob<Result, Input = never> extends Job {
  /** One pass now, or the one that is already running. Throws what the pass throws. */
  run(input?: Input): Promise<Result>;
  /** `run()` plus `onDone`, with a failure reported instead of thrown. What the timers call. */
  runAndReport(input?: Input): Promise<void>;
}

/**
 * A pass that runs `firstDelayMs` after the start and then every `intervalMs`,
 * never two at once: a round that comes up while a pass is still running joins
 * that pass.
 */
export function createIntervalJob<Result, Input = never>(options: IntervalJobOptions<Result, Input>): IntervalJob<Result, Input> {
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<Result> | null = null;
  let reporting: Promise<void> | null = null;
  let stopping = new AbortController();

  function run(input?: Input): Promise<Result> {
    running ??= options.pass(stopping.signal, input).finally(() => {
      running = null;
    });
    return running;
  }

  async function passAndReport(input?: Input): Promise<void> {
    try {
      const result = await run(input);
      await options.onDone?.(result);
    } catch (error) {
      reportError(error, options.errorContext);
    }
  }

  function runAndReport(input?: Input): Promise<void> {
    reporting ??= passAndReport(input).finally(() => {
      reporting = null;
    });
    return reporting;
  }

  function start(): void {
    if (timer) return;
    stopping = new AbortController();
    firstTimer = setTimeout(() => void runAndReport(), options.firstDelayMs);
    firstTimer.unref?.();
    timer = setInterval(() => void runAndReport(), options.intervalMs);
    timer.unref?.();
  }

  async function stop(): Promise<void> {
    if (firstTimer) clearTimeout(firstTimer);
    if (timer) clearInterval(timer);
    firstTimer = null;
    timer = null;
    stopping.abort();
    // A pass that fails is reported by whoever started it.
    await Promise.allSettled([running, reporting]);
  }

  return { name: options.name, start, stop, run, runAndReport };
}
