import { reportError } from "@repo/sentry";

/**
 * How long shutdown waits for the events that are still being handled, and then
 * for each step that finishes up. Docker kills a container 10 seconds after it
 * asked it to stop. With Redis or the database away a step can take for ever,
 * and the ones after it still have to run.
 */
const EVENTS_WAIT_MS = 3_000;
const STEP_WAIT_MS = 2_000;

interface ShutdownDeps {
  /** From here on Twitch sends us nothing new. */
  stopEvents: () => Promise<void>;
  /** Resolves once every event that came in is handled. */
  eventsSettled: () => Promise<void>;
  /** Sends what is buffered and closes the connections, in this order. */
  finish: readonly (() => unknown)[];
  waitMs?: number;
  stepMs?: number;
}

/**
 * The one way the bot stops on SIGINT or SIGTERM. An event that is already
 * claimed is never handled by another bot, so it is finished first, while its
 * connections are still open. A second signal joins the first.
 */
export function createShutdown({ stopEvents, eventsSettled, finish, waitMs = EVENTS_WAIT_MS, stepMs = STEP_WAIT_MS }: ShutdownDeps): () => Promise<void> {
  let done: Promise<void> | null = null;

  async function run(): Promise<void> {
    await stopEvents();
    const isLate = await Promise.race([eventsSettled().then(() => false), Bun.sleep(waitMs).then(() => true)]);
    if (isLate) reportError(new Error("Shutdown cut off events that were still being handled"), "shutdown.unfinished");
    for (const step of finish) {
      const work = (async () => step())().catch((error: unknown) => reportError(error, "shutdown.finish"));
      await Promise.race([work, Bun.sleep(stepMs)]);
    }
  }

  return () => (done ??= run());
}
