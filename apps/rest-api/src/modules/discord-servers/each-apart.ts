import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";

/** How many servers a job works on at the same moment. All of them share one bot, and Discord counts its requests together. */
const AT_ONCE = 8;

// These jobs run every minute, so the same failure comes back every minute:
// report it once, then at most once an hour.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

interface Options {
  /** The Sentry context of an item that fails. */
  context: string;
  /** Aborted when the process stops: what hasn't started is left for a later pass. */
  signal?: AbortSignal;
}

/**
 * Does `work` for every item, a few at a time, each on its own: one that fails
 * is reported and the others go on, and a slow server only holds up its own place.
 */
export async function eachApart<T>(
  items: readonly T[],
  guildIdOf: (item: T) => string,
  { context, signal }: Options,
  work: (item: T) => Promise<unknown>,
): Promise<void> {
  const left = items.values();
  const worker = async () => {
    for (const item of left) {
      if (signal?.aborted) return;
      try {
        await work(item);
      } catch (error) {
        if (allowReport(`${context} ${errorFingerprint(error)}`)) reportError(error, context, { guildId: guildIdOf(item) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
}
