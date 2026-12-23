import { reportError } from "@repo/sentry";
import type { BackgroundWork } from "@/lib/background-work";
import type { Job } from "@/lib/interval-job";

/**
 * How long shutdown waits for open requests, running passes and background
 * work, and then for each flush. Docker kills a container 10 seconds after it
 * asked it to stop, unless the service sets another stop grace period: this
 * wait plus one per flush has to stay under that.
 */
export const STOP_WAIT_MS = 5_000;
export const FLUSH_WAIT_MS = 2_000;

interface ShutdownDeps {
  /** Takes no new requests and resolves when the open ones are answered. */
  stopServer: () => Promise<void>;
  jobs: readonly Job[];
  background: BackgroundWork;
  /** Send what is still buffered, in this order. */
  flushes: readonly (() => Promise<void>)[];
  exit: (code: number) => void;
}

/** Resolves when `work` is done, or after `ms` when it isn't. */
async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  const late = Promise.withResolvers<void>();
  const timer = setTimeout(late.resolve, ms);
  await Promise.race([work, late.promise]);
  clearTimeout(timer);
}

/**
 * The one way this process ends on SIGINT or SIGTERM: stop taking work, wait a
 * bounded time for what is running, report what had to be cut off, flush, exit.
 * A second signal joins the first: Ctrl-C under Doppler sends two.
 */
export function createShutdown({ stopServer, jobs, background, flushes, exit }: ShutdownDeps): () => Promise<void> {
  let done: Promise<void> | null = null;

  async function run(): Promise<void> {
    console.log("[rest-api] shutting down");
    const stillRunning = new Set<string>();
    const stopPart = async (part: string, stop: () => Promise<void>) => {
      stillRunning.add(part);
      await stop().catch((error: unknown) => reportError(error, "shutdown.stop", { part }));
      stillRunning.delete(part);
    };

    // Background work is asked again after the last request, which may have started some.
    const stopServerAndWork = Promise.all([stopPart("requests", stopServer), background.stop()]).then(() => background.stop());
    const stopJobs = jobs.map((job) => stopPart(job.name, () => job.stop()));
    await atMost(STOP_WAIT_MS, Promise.all([stopServerAndWork, ...stopJobs]));

    const work = background.running();
    if (stillRunning.size > 0 || work.length > 0) {
      reportError(new Error("Shutdown cut off work that was still running"), "shutdown.unfinished", {
        stillRunning: [...stillRunning],
        work,
      });
    }

    for (const flush of flushes) await atMost(FLUSH_WAIT_MS, flush());
    exit(0);
  }

  return () => (done ??= run());
}
