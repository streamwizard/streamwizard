import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";

let reported: string[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...sentry,
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));

// What it writes for the alert rule job.stopped.
let points: string[] = [];
const metrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...metrics,
  trackJobRun: (job: string) => void points.push(`run ${job}`),
  trackJobActive: (job: string, { intervalMs }: { intervalMs: number }) => void points.push(`active ${job} ${intervalMs}`),
}));

const { createIntervalJob } = await import("@/lib/interval-job");

const FIRST = 1_000;
const EVERY = 10_000;

/** Lets everything that is already settled run on. The fake clock doesn't hold up promises. */
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  await flush();
}

/** A job whose passes end when the test says so. */
function harness(onDone?: (result: string) => void | Promise<void>) {
  const passes: { signal: AbortSignal; end: (result: string) => void; fail: (error: Error) => void }[] = [];
  const job = createIntervalJob<string>({
    name: "test-job",
    firstDelayMs: FIRST,
    intervalMs: EVERY,
    errorContext: "test-job.pass",
    pass: (signal) => {
      const { promise, resolve, reject } = Promise.withResolvers<string>();
      passes.push({ signal, end: resolve, fail: reject });
      return promise;
    },
    onDone,
  });
  return { job, passes };
}

beforeEach(() => {
  reported = [];
  points = [];
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("interval job", () => {
  it("runs after the first delay and then on every interval", async () => {
    const done: string[] = [];
    const { job, passes } = harness((result) => void done.push(result));
    job.start();
    await advance(FIRST - 1);
    expect(passes).toHaveLength(0);
    await advance(1);
    expect(passes).toHaveLength(1);
    passes[0]!.end("first");
    await flush();

    await advance(EVERY - FIRST);
    expect(passes).toHaveLength(2);
    passes[1]!.end("second");
    await flush();
    expect(done).toEqual(["first", "second"]);
  });

  it("starts its timers once", async () => {
    const { job, passes } = harness();
    job.start();
    job.start();
    await advance(FIRST);
    passes[0]!.end("done");
    await flush();
    await advance(EVERY - FIRST);
    expect(passes).toHaveLength(2);
  });

  it("skips a round while the last pass is still running", async () => {
    const { job, passes } = harness();
    job.start();
    await advance(FIRST);
    await advance(3 * EVERY);
    expect(passes).toHaveLength(1);

    passes[0]!.end("slow");
    await flush();
    await advance(EVERY);
    expect(passes).toHaveLength(2);
  });

  it("shares a running pass with whoever asks for one", async () => {
    const { job, passes } = harness();
    const [a, b] = [job.run(), job.run()];
    expect(a).toBe(b);
    passes[0]!.end("shared");
    expect(await a).toBe("shared");
    expect(passes).toHaveLength(1);
  });

  it("hands its input to the pass", async () => {
    const seen: (boolean | undefined)[] = [];
    const job = createIntervalJob<void, boolean>({
      name: "input",
      firstDelayMs: FIRST,
      intervalMs: EVERY,
      errorContext: "input.pass",
      pass: async (_signal, force) => void seen.push(force),
    });
    await job.run(true);
    await job.runAndReport();
    expect(seen).toEqual([true, undefined]);
  });

  it("reports a failed pass and runs the next one", async () => {
    const { job, passes } = harness();
    job.start();
    await advance(FIRST);
    passes[0]!.fail(new Error("db down"));
    await flush();
    expect(reported).toEqual(["test-job.pass"]);
    await advance(EVERY);
    expect(passes).toHaveLength(2);
  });

  it("says that it is on, and counts the passes that worked", async () => {
    const { job, passes } = harness();
    job.start();
    expect(points).toEqual([`active test-job ${EVERY}`]);
    points = [];

    await advance(FIRST);
    passes[0]!.fail(new Error("db down"));
    await flush();
    expect(points).toEqual([]);
    await advance(EVERY - FIRST);
    passes[1]!.end("done");
    await flush();
    expect(points).toEqual(["run test-job"]);

    // The next pass hangs: no more runs, but it is still on.
    points = [];
    await advance(metrics.JOB_ACTIVE_REPORT_MS);
    expect(points).toEqual([`active test-job ${EVERY}`]);

    points = [];
    void job.stop();
    await advance(metrics.JOB_ACTIVE_REPORT_MS);
    expect(points).toEqual([]);
  });

  it("writes nothing for a job with an alert of its own", async () => {
    const job = createIntervalJob({ name: "own", firstDelayMs: FIRST, intervalMs: EVERY, errorContext: "own.pass", pass: async () => {}, hasOwnAlert: true });
    job.start();
    await advance(FIRST + EVERY);
    await job.stop();
    expect(points).toEqual([]);
  });

  it("clears the first delay when it is stopped before the first pass", async () => {
    const { job, passes } = harness();
    job.start();
    await job.stop();
    await advance(FIRST + 3 * EVERY);
    expect(passes).toHaveLength(0);
  });

  it("asks the running pass to stop and waits for it and what follows it", async () => {
    const after = Promise.withResolvers<void>();
    const { job, passes } = harness(() => after.promise);
    job.start();
    await advance(FIRST);
    expect(passes[0]!.signal.aborted).toBe(false);

    let stopped = false;
    const stop = job.stop().then(() => (stopped = true));
    expect(passes[0]!.signal.aborted).toBe(true);
    await flush();
    expect(stopped).toBe(false);

    passes[0]!.end("done");
    await flush();
    expect(stopped).toBe(false);
    after.resolve();
    await stop;

    await advance(3 * EVERY);
    expect(passes).toHaveLength(1);
  });

  it("waits for a pass that wasn't started by a timer, also when it fails", async () => {
    const { job, passes } = harness();
    const pass = job.run();
    let stopped = false;
    const stop = job.stop().then(() => (stopped = true));
    await flush();
    expect(stopped).toBe(false);
    passes[0]!.fail(new Error("db down"));
    await expect(pass).rejects.toThrow("db down");
    await stop;
  });

  it("can be started again", async () => {
    const { job, passes } = harness();
    job.start();
    await job.stop();
    job.start();
    await advance(FIRST);
    expect(passes).toHaveLength(1);
    expect(passes[0]!.signal.aborted).toBe(false);
  });
});
