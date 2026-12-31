import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { DelayedError, type Job } from "bullmq";
import type { PlaceOf, PlaceTable, SharedPlaces } from "./place-table";

/**
 * Shares the places for steps between streamers, so many or slow steps of one
 * don't hold up the others. The places of all engine processes count together
 * (`place-table.ts`): a job goes to whichever process is free.
 *
 * A step can't be stopped halfway, so a place that is lent out is gone for as
 * long as the step takes. That is why a streamer who is alone doesn't get them all.
 */

/** How often a process says it is still there. It also looks for waiting jobs then, for when the one that would call them is gone. */
const RENEW_MS = 2_000;
/**
 * A job that nobody calls back returns by itself after this, and is set aside
 * again when its streamer still has no room. Spread out, so a long line doesn't
 * return at once.
 */
const RETURNS_MS = { min: 30_000, spread: 30_000 };

/**
 * Whether a streamer may have another place. With steps running: only while
 * more are free than they already have, on top of a few that are kept for a
 * streamer with nothing running.
 */
export function hasRoom(userId: string, { total, taken }: Pick<PlaceTable, "total" | "taken">): boolean {
  const free = total - taken.length;
  const theirs = placesOf(userId, taken);
  return theirs === 0 ? free > 0 : theirs < free - Math.round(total / 8);
}

/** Whether a job may keep the place it just took. The table has that place in it. */
function mayStay(userId: string, { total, taken, waiting }: PlaceTable): boolean {
  // Older ones of this streamer are waiting: those go first.
  if (waiting.includes(userId)) return false;
  const others = taken.filter((_, index) => index !== taken.indexOf(userId));
  // With nothing running it always goes, also when there are more jobs than places for a moment.
  return !others.includes(userId) || hasRoom(userId, { total, taken: others });
}

const placesOf = (userId: string, taken: string[]): number => taken.filter((other) => other === userId).length;

/** Whose job to call back now: the streamer with room who has the fewest places, and of those the one who was called the longest ago. */
export function nextStreamer(table: PlaceTable): string | undefined {
  return table.waiting
    .filter((userId) => hasRoom(userId, table))
    .sort((a, b) => placesOf(a, table.taken) - placesOf(b, table.taken))[0];
}

type PlacedJob = Pick<Job, "id" | "timestamp" | "token" | "moveToDelayed">;

type PlaceRunnerDeps = {
  shared: SharedPlaces;
  /** Puts a delayed job at the front of the queue. False when it isn't delayed anymore, or gone. */
  callBack(jobId: string): Promise<boolean>;
  later?: (renew: () => void, ms: number) => void;
};

/**
 * Runs jobs in their streamer's places. Without room a job goes back to the
 * queue as a delayed one, which is not a try: BullMQ leaves `attemptsMade` as
 * it is and says neither "completed" nor "failed".
 */
export function createPlaceRunner({ shared, callBack, later = setTimeout }: PlaceRunnerDeps) {
  // Without the table every step would fail the same way: once an hour per kind.
  const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
  const running = new Set<PlaceOf>();
  let stopped = false;

  /** Calls jobs back for as long as there is room. */
  async function callWaiting(table: PlaceTable): Promise<void> {
    for (let userId = nextStreamer(table); userId !== undefined; userId = nextStreamer(table)) {
      const called = await shared.call(userId, table.taken.length);
      table = called;
      if (called.jobId !== null && !(await callBack(called.jobId))) table = await shared.leave(userId, called.jobId);
    }
  }

  /** A table that can't be reached never costs a step: a place comes free by itself after a while, and a job that isn't called returns by itself. */
  async function harmless<T>(work: Promise<T>): Promise<T | null> {
    try {
      return await work;
    } catch (error) {
      // While it stops, the connection may close first.
      if (!stopped && allowReport(errorFingerprint(error))) reportError(error, "steps.places");
      return null;
    }
  }

  async function renew(): Promise<void> {
    if (stopped) return;
    await harmless(shared.renew(running).then(callWaiting));
    later(renew, RENEW_MS);
  }

  return {
    async run(job: PlacedJob, userId: string, work: () => Promise<void>): Promise<void> {
      const jobId = String(job.id);
      const table = await harmless(shared.take(userId, jobId));
      if (table && !table.kept && !mayStay(userId, table)) {
        await job.moveToDelayed(Date.now() + RETURNS_MS.min + Math.random() * RETURNS_MS.spread, job.token);
        // Only now can it be called back. Room that came in the meantime is used at once.
        await harmless(shared.setAside(userId, jobId, job.timestamp).then(callWaiting));
        throw new DelayedError();
      }
      const place = { userId, jobId };
      running.add(place);
      try {
        await work();
      } finally {
        running.delete(place);
        // Before BullMQ ends this job, so the one that is called back is there when it looks for the next.
        await harmless(shared.leave(userId, jobId).then(callWaiting));
      }
    },

    start: () => void renew(),
    /** This process takes no more jobs. The ones it still runs end as usual, and the other processes call the rest. */
    stop: () => {
      stopped = true;
      void harmless(shared.quit(running));
    },
  };
}
