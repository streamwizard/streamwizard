import { beforeEach, describe, expect, it, mock } from "bun:test";

let reported: { context: string; extra?: Record<string, unknown> }[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...sentry,
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));

const { createBackgroundWork } = await import("@/lib/background-work");

/** Lets everything that is already settled run on. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  reported = [];
});

describe("background work", () => {
  it("lists work until it is done", async () => {
    const background = createBackgroundWork();
    const work = Promise.withResolvers<void>();
    background.run("clips-sync.run", work.promise, { userId: "u1" });
    expect(background.running()).toEqual([{ context: "clips-sync.run", userId: "u1" }]);
    work.resolve();
    await flush();
    expect(background.running()).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("reports work that fails, with its context", async () => {
    const background = createBackgroundWork();
    background.run("eventsub.stream-online", Promise.reject(new Error("db down")), { userId: "u1" });
    await flush();
    expect(reported).toEqual([{ context: "eventsub.stream-online", extra: { userId: "u1" } }]);
    expect(background.running()).toEqual([]);
  });

  it("stops at once when nothing is running", async () => {
    const background = createBackgroundWork();
    expect(background.stopping.aborted).toBe(false);
    await background.stop();
    expect(background.stopping.aborted).toBe(true);
  });

  it("waits for running work, and for work that starts meanwhile", async () => {
    const background = createBackgroundWork();
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    background.run("first", first.promise);

    let stopped = false;
    const stop = background.stop().then(() => (stopped = true));
    background.run("second", second.promise);
    first.resolve();
    await flush();
    expect(stopped).toBe(false);
    second.reject(new Error("failed"));
    await stop;
    expect(reported).toEqual([{ context: "second", extra: {} }]);
  });
});
