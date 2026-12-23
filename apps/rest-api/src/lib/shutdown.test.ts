import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import type { Job } from "@/lib/interval-job";

let reported: { context: string; extra?: Record<string, unknown> }[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...sentry,
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));

const { createBackgroundWork } = await import("@/lib/background-work");
const { createShutdown, FLUSH_WAIT_MS, STOP_WAIT_MS } = await import("@/lib/shutdown");

/** Lets everything that is already settled run on. The fake clock doesn't hold up promises. */
async function flush() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const NEVER = new Promise<never>(() => {});

interface Setup {
  jobs?: Job[];
  /** Resolves when the open requests are answered. */
  requests?: Promise<void>;
  /** The first of the two flushes. */
  flushed?: Promise<void>;
}

function harness({ jobs = [], requests = Promise.resolve(), flushed = Promise.resolve() }: Setup = {}) {
  const calls: string[] = [];
  const background = createBackgroundWork();
  const shutdown = createShutdown({
    stopServer: () => {
      calls.push("server");
      return requests;
    },
    jobs,
    background,
    flushes: [() => flushed, async () => void calls.push("flush")],
    exit: (code) => void calls.push(`exit ${code}`),
  });
  return { calls, background, shutdown };
}

function job(name: string, stop: () => Promise<void>): Job {
  return { name, start: () => {}, stop };
}

beforeEach(() => {
  reported = [];
  spyOn(console, "log").mockImplementation(() => {});
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  mock.restore();
});

describe("shutdown", () => {
  it("stops the server and every job, then flushes and exits", async () => {
    const stopped: string[] = [];
    const jobs = ["a", "b"].map((name) => job(name, async () => void stopped.push(name)));
    const { calls, shutdown } = harness({ jobs });
    await shutdown();
    expect(stopped).toEqual(["a", "b"]);
    expect(calls).toEqual(["server", "flush", "exit 0"]);
    expect(reported).toEqual([]);
  });

  it("waits for a running pass and for background work", async () => {
    const pass = Promise.withResolvers<void>();
    const work = Promise.withResolvers<void>();
    const { calls, background, shutdown } = harness({ jobs: [job("a", () => pass.promise)] });
    background.run("eventsub.stream-offline", work.promise);
    const done = shutdown();
    pass.resolve();
    await flush();
    expect(calls).toEqual(["server"]);
    work.resolve();
    await done;
    expect(calls).toEqual(["server", "flush", "exit 0"]);
  });

  it("waits for work started by a request that was still open", async () => {
    const request = Promise.withResolvers<void>();
    const work = Promise.withResolvers<void>();
    const { calls, background, shutdown } = harness({ requests: request.promise });
    const done = shutdown();
    await flush();
    background.run("eventsub.stream-online", work.promise);
    request.resolve();
    await flush();
    expect(calls).toEqual(["server"]);
    work.resolve();
    await done;
    expect(calls).toEqual(["server", "flush", "exit 0"]);
  });

  it("gives up after the wait, says what it cut off, and still flushes", async () => {
    const { calls, background, shutdown } = harness({
      jobs: [job("done", async () => {}), job("stuck", () => NEVER)],
      requests: NEVER,
    });
    background.run("eventsub.stream-online", NEVER, { userId: "u1" });
    const done = shutdown();
    await flush();
    jest.advanceTimersByTime(STOP_WAIT_MS - 1);
    await flush();
    expect(calls).toEqual(["server"]);
    jest.advanceTimersByTime(1);
    await done;
    expect(calls).toEqual(["server", "flush", "exit 0"]);
    expect(reported).toEqual([
      {
        context: "shutdown.unfinished",
        extra: {
          stillRunning: ["requests", "stuck"],
          work: [{ context: "eventsub.stream-online", userId: "u1" }],
        },
      },
    ]);
  });

  it("goes on to the next flush when one hangs", async () => {
    const { calls, shutdown } = harness({ flushed: NEVER });
    const done = shutdown();
    await flush();
    expect(calls).toEqual(["server"]);
    jest.advanceTimersByTime(FLUSH_WAIT_MS);
    await done;
    expect(calls).toEqual(["server", "flush", "exit 0"]);
  });

  it("stays within Docker's 10 seconds", () => {
    expect(STOP_WAIT_MS + 2 * FLUSH_WAIT_MS).toBeLessThan(10_000);
  });

  it("reports a job that can't be stopped and stops the rest", async () => {
    const stopped: string[] = [];
    const jobs = [
      job("broken", async () => {
        throw new Error("no");
      }),
      job("fine", async () => void stopped.push("fine")),
    ];
    const { calls, shutdown } = harness({ jobs });
    await shutdown();
    expect(stopped).toEqual(["fine"]);
    expect(reported).toEqual([{ context: "shutdown.stop", extra: { part: "broken" } }]);
    expect(calls).toEqual(["server", "flush", "exit 0"]);
  });

  it("runs once when a second signal comes in", async () => {
    const { calls, shutdown } = harness();
    await Promise.all([shutdown(), shutdown()]);
    expect(calls).toEqual(["server", "flush", "exit 0"]);
  });
});
