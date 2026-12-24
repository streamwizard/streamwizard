import { beforeEach, expect, it, mock, setSystemTime } from "bun:test";

const reported = mock((_error: unknown, _context: string, _details: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
const { eachApart } = await import("./each-apart");

beforeEach(() => {
  setSystemTime();
  reported.mockClear();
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
