import { afterEach, beforeEach, expect, it, mock, setSystemTime, spyOn } from "bun:test";

const reported = mock((_error: unknown, _context: string, _details: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
const pace = await import("./discord-pace");
const { eachApart } = await import("./each-apart");

beforeEach(() => {
  setSystemTime();
  reported.mockClear();
});
afterEach(() => {
  mock.restore();
});

const guilds = Array.from({ length: 20 }, (_, i) => `${i}`);
const guildIdOf = (guildId: string) => guildId;

it("does every item, a few at the same moment", async () => {
  const done: string[] = [];
  let [busy, most] = [0, 0];
  await eachApart(guilds, guildIdOf, { context: "test.all" }, async (guildId) => {
    most = Math.max(most, ++busy);
    await Bun.sleep(1);
    busy--;
    done.push(guildId);
  });
  expect(done.sort()).toEqual([...guilds].sort());
  expect(most).toBe(8);
});

it("goes on after one that fails, and reports the same failure once an hour", async () => {
  const done: string[] = [];
  const pass = () =>
    eachApart(guilds, guildIdOf, { context: "test.fails" }, async (guildId) => {
      if (Number(guildId) < 9) throw new Error("No answer");
      done.push(guildId);
    });
  await pass();
  expect(done).toHaveLength(11);
  expect(reported.mock.calls.map(([, context, details]) => [context, details])).toEqual([["test.fails", { guildId: "0" }]]);
  await pass();
  expect(reported).toHaveBeenCalledTimes(1);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pass();
  expect(reported).toHaveBeenCalledTimes(2);
});

it("starts nothing new once the process stops", async () => {
  const stop = new AbortController();
  let started = 0;
  await eachApart(guilds, guildIdOf, { context: "test.stop", signal: stop.signal }, async () => {
    started++;
    stop.abort();
  });
  expect(started).toBe(1);
});

it("only lets an item start when it is its turn, if the work asks for that", async () => {
  const turns: (() => void)[] = [];
  spyOn(pace, "takeTurn").mockImplementation(() => new Promise((resolve) => turns.push(() => resolve(true))));
  const done: string[] = [];
  const work = async (guildId: string) => void done.push(guildId);
  await eachApart(["a"], guildIdOf, { context: "test.free" }, work);
  expect([done, turns.length]).toEqual([["a"], 0]);

  const pass = eachApart(["b", "c"], guildIdOf, { context: "test.turn", inTurn: true }, work);
  await Bun.sleep(1);
  expect(done).toEqual(["a"]);
  turns[1]?.();
  await Bun.sleep(1);
  expect(done).toEqual(["a", "c"]);
  turns[0]?.();
  await pass;
  expect(done).toEqual(["a", "c", "b"]);
});
