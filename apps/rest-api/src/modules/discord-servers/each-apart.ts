import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { takeTurn } from "@/modules/discord-servers/discord-pace";

/** How many servers a job works on at the same moment. */
const AT_ONCE = 8;

// These jobs run every minute, so the same failure comes back every minute:
// report it once, then at most once an hour.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

interface Options {
  /** The Sentry context of an item that fails. */
  context: string;
  /** Aborted when the process stops: what hasn't started is left for a later pass. */
  signal?: AbortSignal;
  /**
   * Each item waits for its turn to ask Discord something (discord-pace.ts).
   * For work of about one request per item. Leave it out for work that takes
   * its turns itself, or asks Discord nothing.
   */
  inTurn?: boolean;
}

/**
 * Does `work` for every item, a few at a time, each on its own: one that fails
 * is reported and the others go on, and a slow server only holds up its own place.
 */
export async function eachApart<T>(
  items: readonly T[],
  guildIdOf: (item: T) => string,
  { context, signal, inTurn = false }: Options,
  work: (item: T) => Promise<unknown>,
): Promise<void> {
  const left = items.values();
  const worker = async () => {
    for (const item of left) {
      if (inTurn && !signal?.aborted) await takeTurn("rest", { isPatient: true });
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

/** Per pass, so a list that keeps growing can't keep one going forever. */
const MAX_BATCHES = 20;

/** Does what a claim function hands out, until it hands out nothing: work can lead to more work that is due right away. */
export async function eachClaimed<T>(
  claim: () => Promise<readonly T[]>,
  guildIdOf: (item: T) => string,
  options: Options,
  work: (item: T) => Promise<unknown>,
): Promise<void> {
  for (let batch = 0; batch < MAX_BATCHES && !options.signal?.aborted; batch++) {
    const items = await claim();
    if (items.length === 0) return;
    await eachApart(items, guildIdOf, options, work);
  }
}
