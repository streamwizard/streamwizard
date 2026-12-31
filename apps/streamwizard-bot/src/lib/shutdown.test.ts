import { beforeEach, expect, mock, test } from "bun:test";

const reported: string[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...sentry, reportError: (_error: unknown, context: string) => void reported.push(context) }));

const { createShutdown } = await import("./shutdown");

/** Shuts down with one event running, and says in which order things happened. */
function harness(event: Promise<void>, waitMs?: number) {
  const order: string[] = [];
  const step = (name: string) => async () => void order.push(name);
  const shutdown = createShutdown({
    stopEvents: step("no new events"),
    eventsSettled: () => event.then(step("event done")),
    finish: [step("flush"), step("disconnect"), step("exit")],
    waitMs,
  });
  return { order, shutdown };
}

beforeEach(() => void (reported.length = 0));

test("an event that is running is finished before anything it needs goes away", async () => {
  const event = Promise.withResolvers<void>();
  const { order, shutdown } = harness(event.promise);
  const done = shutdown();
  await Bun.sleep(0);
  expect(order).toEqual(["no new events"]);
  event.resolve();
  await done;
  expect(order).toEqual(["no new events", "event done", "flush", "disconnect", "exit"]);
  expect(reported).toEqual([]);
});

test("an event that hangs doesn't keep the bot from stopping, and is reported", async () => {
  const { order, shutdown } = harness(new Promise(() => {}), 1);
  await shutdown();
  expect(order).toEqual(["no new events", "flush", "disconnect", "exit"]);
  expect(reported).toEqual(["shutdown.unfinished"]);
});

test("a second signal joins the first", async () => {
  const { order, shutdown } = harness(Promise.resolve());
  await Promise.all([shutdown(), shutdown()]);
  expect(order.filter((name) => name === "exit")).toHaveLength(1);
});

test("a step that hangs or fails doesn't keep the ones after it from running", async () => {
  const order: string[] = [];
  const fails = () => {
    throw new Error("closed already");
  };
  const finish = [() => new Promise(() => {}), fails, async () => fails(), () => void order.push("exit")];
  await createShutdown({ stopEvents: async () => {}, eventsSettled: async () => {}, finish, stepMs: 1 })();
  expect(order).toEqual(["exit"]);
  expect(reported).toEqual(["shutdown.finish", "shutdown.finish"]);
});
