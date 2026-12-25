import { backgroundWork } from "@/lib/background-work";

// Discord takes 50 requests a second from one bot, whichever app sends them:
// rest-api, the bot itself and the steps of workflows. This is rest-api's share.
// Every job for the servers of streamers takes a turn here before it asks
// Discord something, so a busy evening in one of them doesn't get the others
// refused. Giving and taking roles has its own pace, per server
// (roles/grant-worker.ts). In memory: during a deploy both processes have a share.

/** What the request is for, by who goes first: a stream that starts, one that ends, everything else. */
export type Urgency = "start" | "end" | "rest";
const FIRST_TO_LAST = ["start", "end", "rest"] as const;

/** Requests in any one second. */
const PER_SECOND = 35;
/** A claim on a row counts for a minute, so whoever waits stops well before that. */
const LONGEST_WAIT_MS = 20_000;
/** For each of the three. More can't have their turn within that time anyway. */
const LONGEST_LINE = PER_SECOND * (LONGEST_WAIT_MS / 1000);

interface Waiting {
  since: number;
  isPatient: boolean;
  done: (hasTurn: boolean) => void;
}

interface PaceOptions {
  /** Aborted when the process stops: nobody waits any longer. */
  stopping: AbortSignal;
  perSecond?: number;
  longestWaitMs?: number;
  longestLine?: number;
}

export function createPace({
  stopping,
  perSecond = PER_SECOND,
  longestWaitMs = LONGEST_WAIT_MS,
  longestLine = LONGEST_LINE,
}: PaceOptions) {
  const lines: Record<Urgency, Waiting[]> = { start: [], end: [], rest: [] };
  /** When the last turns were given, oldest first. */
  const given: number[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sendAway = (urgency: Urgency, isDone: (waiting: Waiting) => boolean): void => {
    const [leaving, staying] = [lines[urgency].filter(isDone), lines[urgency].filter((waiting) => !isDone(waiting))];
    lines[urgency] = staying;
    for (const waiting of leaving) waiting.done(false);
  };

  function serve(): void {
    timer = null;
    // Not the wall clock, which can be set.
    const now = performance.now();
    for (const urgency of FIRST_TO_LAST) sendAway(urgency, ({ since, isPatient }) => !isPatient && now - since >= longestWaitMs);

    while (given.length > 0 && now - given[0]! >= 1000) given.shift();
    for (const urgency of FIRST_TO_LAST) {
      while (given.length < perSecond) {
        const next = lines[urgency].shift();
        if (!next) break;
        given.push(now);
        next.done(true);
      }
    }
    if (FIRST_TO_LAST.some((urgency) => lines[urgency].length > 0)) timer = setTimeout(serve, Math.ceil(given[0]! + 1000 - now));
  }

  stopping.addEventListener("abort", () => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const urgency of FIRST_TO_LAST) sendAway(urgency, () => true);
  });

  /**
   * Waits for a turn to send one request. False when too much is waiting or the
   * process stops: leave the work in the database, for a later pass. `isPatient`
   * is for work that has no such place, and waits as long as it takes. It still
   * gets false when the process stops.
   */
  return function takeTurn(urgency: Urgency, { isPatient = false } = {}): Promise<boolean> {
    if (stopping.aborted || (!isPatient && lines[urgency].length >= longestLine)) return Promise.resolve(false);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    lines[urgency].push({ since: performance.now(), isPatient, done: resolve });
    if (!timer) serve();
    return promise;
  };
}

/** The one of this process. */
export const takeTurn = createPace({ stopping: backgroundWork.stopping });
