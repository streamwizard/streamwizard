import { reportError } from "@repo/sentry";

/** What a piece of work is, for the reports: its Sentry context and the ids that go with it. */
type WorkInfo = { context: string } & Record<string, unknown>;

/**
 * Work nobody waits for, such as a webhook handler that goes on after Twitch
 * has its answer. Everything handed to `run` is reported when it fails, and
 * known to shutdown, which waits for it and names what it had to cut off.
 */
export function createBackgroundWork() {
  const running = new Map<Promise<void>, WorkInfo>();
  const stopping = new AbortController();

  /** Takes over a promise nobody awaits. */
  function run(context: string, work: Promise<unknown>, extra: Record<string, unknown> = {}): void {
    const tracked: Promise<void> = work
      .catch((error: unknown) => reportError(error, context, extra))
      .then(() => void running.delete(tracked));
    running.set(tracked, { ...extra, context });
  }

  /** Aborts `stopping` and resolves once nothing is running, including work that started meanwhile. */
  async function stop(): Promise<void> {
    stopping.abort();
    while (running.size > 0) await Promise.all(running.keys());
  }

  return {
    run,
    stop,
    running: (): WorkInfo[] => [...running.values()],
    /** Aborted once the process is stopping. Long work checks it between steps and ends early. */
    stopping: stopping.signal,
  };
}

export type BackgroundWork = ReturnType<typeof createBackgroundWork>;

/** The one of this process. index.ts gives it to shutdown. */
export const backgroundWork = createBackgroundWork();
