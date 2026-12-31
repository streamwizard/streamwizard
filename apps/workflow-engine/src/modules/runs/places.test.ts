import { beforeEach, describe, expect, mock, test } from "bun:test";
import { DelayedError } from "bullmq";
import type { PlaceOf, PlaceTable, SharedPlaces } from "./place-table";

const reported: string[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...sentry,
  reportError: (_error: unknown, context: string) => void reported.push(context),
}));

const { createPlaceRunner, hasRoom, nextStreamer } = await import("./places");

/** Gives each streamer places until they get no more, one streamer after another. Returns how many each got. */
function fill(total: number, streamers: string[]): number[] {
  const taken: string[] = [];
  return streamers.map((userId) => {
    const before = taken.length;
    while (hasRoom(userId, { total, taken })) taken.push(userId);
    return taken.length - before;
  });
}

describe("who gets a place", () => {
  test("busy streamers who come one after another leave places for one with nothing running", () => {
    // The last three places are only for streamers with nothing running, one each.
    expect(fill(20, ["a", "b", "c", "d", "e", "f", "g", "h"])).toEqual([9, 4, 2, 1, 1, 1, 1, 1]);
  });

  test("the places of all engines count together", () => {
    expect(fill(40, ["a", "b"])).toEqual([18, 9]);
  });

  test("with one or two places everybody still gets a turn", () => {
    expect(fill(1, ["a"])).toEqual([1]);
    expect(fill(2, ["a", "b"])).toEqual([1, 1]);
  });

  test("the streamer with room who has the fewest places is called first", () => {
    expect(nextStreamer({ total: 20, taken: ["a", "a", "b"], waiting: ["a", "b"] })).toBe("b");
    expect(nextStreamer({ total: 20, taken: ["a", "a", "b"], waiting: ["a", "b", "c"] })).toBe("c");
    expect(nextStreamer({ total: 20, taken: ["a", "b"], waiting: ["b", "a"] })).toBe("b");
    expect(nextStreamer({ total: 4, taken: ["a", "a"], waiting: ["a"] })).toBeUndefined();
  });
});

/** What the engines share, in memory: the queue's delayed and called jobs, and the table in Redis. Does what the scripts in place-table.ts do. */
function sharedQueue() {
  const delayed = new Map<string, { until: number; token?: string }>();
  const called: string[] = [];
  const engines = new Map<object, number>();
  let taken: PlaceOf[] = [];
  let line: (PlaceOf & { since: number })[] = [];
  let waiting: string[] = [];
  const lineOf = (userId: string) => line.filter((entry) => entry.userId === userId).sort((a, b) => a.since - b.since);
  const table = (): PlaceTable => ({
    total: [...engines.values()].reduce((sum, places) => sum + places, 0),
    taken: taken.map(({ userId }) => userId),
    waiting: [...waiting],
  });
  const without = <T extends PlaceOf>(list: T[], jobId: string) => list.filter((entry) => entry.jobId !== jobId);

  /** One engine process. `tick` does what its timer does. */
  function engine(total: number, changes: Partial<SharedPlaces> = {}) {
    const timers: (() => void)[] = [];
    const self = {};
    const shared: SharedPlaces = {
      async take(userId, jobId) {
        const kept = taken.some((place) => place.jobId === jobId);
        taken = [...without(taken, jobId), { userId, jobId }];
        line = without(line, jobId);
        if (lineOf(userId).length === 0) waiting = waiting.filter((other) => other !== userId);
        return { ...table(), kept };
      },
      async leave(_userId, jobId) {
        taken = without(taken, jobId);
        return table();
      },
      async setAside(userId, jobId, since) {
        taken = without(taken, jobId);
        line = [...line, { userId, jobId, since }];
        if (!waiting.includes(userId)) waiting.push(userId);
        return table();
      },
      async call(userId, seen) {
        const [oldest] = lineOf(userId);
        if (!oldest || taken.length > seen) return { ...table(), jobId: null };
        line = without(line, oldest.jobId);
        waiting = waiting.filter((other) => other !== userId);
        if (lineOf(userId).length > 0) waiting.push(userId);
        taken.push({ userId, jobId: oldest.jobId });
        return { ...table(), jobId: oldest.jobId };
      },
      async renew(jobs) {
        engines.set(self, total);
        for (const job of jobs) taken = [...without(taken, job.jobId), job];
        return table();
      },
      async quit(jobs) {
        engines.delete(self);
        for (const { jobId } of jobs) taken = without(taken, jobId);
      },
      ...changes,
    };
    const placed = createPlaceRunner({
      shared,
      callBack: async (jobId) => delayed.delete(jobId) && called.push(jobId) > 0,
      later: (renew) => void timers.push(renew),
    });
    const runJob = (job: Parameters<typeof placed.run>[0], userId: string, work: () => Promise<void> = async () => {}) => placed.run(job, userId, work);
    const run = (id: string, userId: string, work?: () => Promise<void>, since = 1) =>
      runJob({ id, timestamp: since, token: `t-${id}`, moveToDelayed: async (until, token) => void delayed.set(id, { until, token }) }, userId, work);
    /** A job that runs until `end`. */
    const hold = async (id: string, userId: string) => {
      const busy = Promise.withResolvers<void>();
      const done = run(id, userId, () => busy.promise);
      await settle();
      return { end: () => (busy.resolve(), done) };
    };
    const tick = async () => {
      timers.shift()?.();
      await settle();
    };
    return { run, runJob, hold, tick, timers, start: () => (placed.start(), settle()), stop: () => (placed.stop(), settle()) };
  }
  return { engine, delayed, called, table, crash: () => ((taken = []), engines.clear()) };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("running a job in its streamer's place", () => {
  beforeEach(() => void reported.splice(0));

  test("without room it is delayed and not run, and the oldest is called back when a place comes free", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    const first = await engine.hold("one", "a");
    let ran = false;
    await expect(engine.run("young", "a", async () => void (ran = true), 20)).rejects.toBeInstanceOf(DelayedError);
    await expect(engine.run("old", "a", undefined, 10)).rejects.toBeInstanceOf(DelayedError);
    expect(ran).toBe(false);
    expect(queue.delayed.get("young")).toEqual({ until: expect.any(Number), token: "t-young" });
    expect(queue.delayed.get("young")!.until).toBeGreaterThan(Date.now());
    expect(queue.called).toEqual([]);

    await first.end();
    expect(queue.called).toEqual(["old"]);
    // Its place is kept: a newer job doesn't get in first.
    await expect(engine.run("newer", "a")).rejects.toBeInstanceOf(DelayedError);
    await engine.run("old", "a", async () => void (ran = true));
    expect(ran).toBe(true);
  });

  test("a streamer with nothing running always goes, also when all places are taken", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(1);
    await engine.start();
    await engine.hold("one", "a");
    await engine.run("two", "b");
    expect(queue.delayed.size).toBe(0);
  });

  test("with more busy streamers than places they take turns", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(1);
    await engine.start();
    const streamers = ["a", "b", "c"];
    const first = [];
    for (const userId of streamers) first.push(await engine.hold(`${userId}0`, userId));
    for (const userId of streamers) for (const nr of [1, 2, 3]) await engine.run(userId + nr, userId, undefined, nr).catch(() => {});
    for (const { end } of first) await end();
    // Each one that ends calls the next.
    for (let nr = 0; nr < queue.called.length; nr++) await engine.run(queue.called[nr]!, queue.called[nr]![0]!);
    expect(queue.called).toEqual(["a1", "b1", "c1", "a2", "b2", "c2", "a3", "b3", "c3"]);
    expect(queue.table()).toMatchObject({ taken: [], waiting: [] });
  });

  test("a new step doesn't pass older ones of the same streamer, also when that streamer has nothing running", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(1);
    await engine.start();
    const [mine, other] = [await engine.hold("one", "a"), await engine.hold("other", "b")];
    await engine.run("old", "a", undefined, 1).catch(() => {});
    await mine.end();
    await expect(engine.run("new", "a", undefined, 2)).rejects.toBeInstanceOf(DelayedError);
    await other.end();
    expect(queue.called).toEqual(["old"]);
  });

  test("with one engine full of a streamer's slow steps and one idle, their next step runs at once, on either", async () => {
    const queue = sharedQueue();
    const [full, idle] = [queue.engine(2), queue.engine(2)];
    await full.start();
    await full.hold("slow", "a");
    await expect(full.run("quick", "a")).rejects.toBeInstanceOf(DelayedError);
    // The idle one starts, and calls what the full one set aside.
    await idle.start();
    expect(queue.called).toEqual(["quick"]);
    await full.run("quick", "a");
    await full.run("next", "a");
    await idle.run("last", "a");
    expect(queue.delayed.size).toBe(0);
  });

  test("an engine that stops leaves nothing behind: the next one calls everything it has room for", async () => {
    const queue = sharedQueue();
    const old = queue.engine(2);
    await old.start();
    const last = await old.hold("last", "a");
    const ids = ["two", "three", "four"];
    for (const id of ids) await old.run(id, "a").catch(() => {});
    await old.stop();
    // Its places don't count anymore, also not the one that is still in use.
    expect(queue.table()).toEqual({ total: 0, taken: [], waiting: ["a"] });
    await old.tick();
    expect(old.timers).toEqual([]);

    await queue.engine(20).start();
    expect(queue.called).toEqual(ids);
    expect(queue.delayed.size).toBe(0);
    await last.end();
  });

  test("an engine that still takes a job while it stops runs it, but its places stay out", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    await engine.stop();
    const late = await engine.hold("late", "a");
    expect(queue.table()).toEqual({ total: 0, taken: ["a"], waiting: [] });
    await late.end();
    expect(queue.table().taken).toEqual([]);
  });

  test("what a crashed engine set aside is called by another one that has nothing to do", async () => {
    const queue = sharedQueue();
    const [crashed, other] = [queue.engine(1), queue.engine(1)];
    await crashed.start();
    await other.start();
    await crashed.hold("one", "a");
    await crashed.run("two", "a").catch(() => {});
    expect(queue.called).toEqual([]);
    queue.crash();
    await other.tick();
    expect(queue.called).toEqual(["two"]);
  });

  test("a place that comes free while a job is being set aside is used at once", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    const first = await engine.hold("one", "a");
    const [asking, answered] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const moveToDelayed = async (until: number) => {
      asking.resolve();
      await answered.promise;
      queue.delayed.set("two", { until });
    };
    const second = engine.runJob({ id: "two", timestamp: 1, token: "t", moveToDelayed }, "a").catch((error) => error);
    await asking.promise;
    await first.end();
    expect(queue.called).toEqual([]);
    answered.resolve();
    expect(await second).toBeInstanceOf(DelayedError);
    expect(queue.called).toEqual(["two"]);
  });

  test("a job that is done gives its place back for good", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    const running = await engine.hold("one", "a");
    await engine.run("done", "b");
    await engine.tick();
    expect(queue.table().taken).toEqual(["a"]);
    await running.end();
    await engine.tick();
    expect(queue.table().taken).toEqual([]);
  });

  test("a job that fails gives its place back and keeps its own error", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    const broken = new Error("db away");
    await expect(engine.run("one", "a", () => Promise.reject(broken))).rejects.toBe(broken);
    expect(queue.table().taken).toEqual([]);
  });

  test("a waiting job that is gone is skipped, and the next one is called", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    const first = await engine.hold("one", "a");
    for (const id of ["removed", "next"]) await engine.run(id, "a").catch(() => {});
    queue.delayed.delete("removed");
    await first.end();
    expect(queue.called).toEqual(["next"]);
    expect(queue.table()).toMatchObject({ taken: ["a"], waiting: [] });
  });

  test("a job that couldn't be set aside keeps that error, and isn't called back", async () => {
    const queue = sharedQueue();
    const engine = queue.engine(2);
    await engine.start();
    await engine.hold("one", "a");
    const lockLost = new Error("Missing lock");
    queue.delayed.set = () => {
      throw lockLost;
    };
    await expect(engine.run("two", "a")).rejects.toBe(lockLost);
    expect(queue.table().waiting).toEqual([]);
  });

  test("a table that can't be reached costs no step, and is reported once", async () => {
    const away = () => Promise.reject(new Error("Redis is away"));
    const queue = sharedQueue();
    const engine = queue.engine(2, { take: away, leave: away, renew: away });
    await engine.start();
    let ran = 0;
    for (const id of ["one", "two"]) await engine.run(id, "a", async () => void ran++);
    expect(ran).toBe(2);
    expect(reported).toEqual(["steps.places"]);
    expect(engine.timers).toHaveLength(1);
  });
});
