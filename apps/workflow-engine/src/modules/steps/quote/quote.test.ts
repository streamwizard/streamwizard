import { describe, expect, test } from "bun:test";
import type { Quote, QuoteValues } from "@repo/supabase/queries/quotes/quotes";
import { branchesOf } from "@repo/workflows/definition/graph";
import type { BoundHandler, StepServices } from "../types";
import { ctx, httpError, servicesWith } from "../twitch/test-kit";
import { quoteGetHandler, quoteRemoveHandler, quoteSaveHandler } from "./quote";

const QUOTE: Quote = { id: "a", number: 12, text: "I'm not lost", game: "Minecraft", quoted_on: "2026-12-29" };

type Quotes = StepServices["quotes"];
const playing = { channels: { getChannelInformation: async () => ({ game_name: "Minecraft" }) } };
const run = (handler: BoundHandler, config: object, typed: string, quotes: Partial<Quotes>, twitch: Record<string, unknown> = playing) => {
  const services = servicesWith(twitch);
  return handler.run({ config, scope: { event: { text: typed }, timeZone: "Pacific/Kiritimati" }, ctx, services: { ...services, quotes: { ...services.quotes, ...quotes } } });
};

describe("Get a quote", () => {
  const get = (typed: string, quotes: Partial<Quotes>) => run(quoteGetHandler, { find: "{{ event.text }}" }, typed, quotes);

  test("a number is that quote, a word one with it, nothing any of them", async () => {
    const asked: unknown[] = [];
    const quotes: Partial<Quotes> = { get: async (_user, number) => (asked.push(number), QUOTE), random: async (_user, search) => (asked.push(search), QUOTE) };
    for (const typed of ["12", "#12", "pizza", "", "12 monkeys"]) await get(typed, quotes);
    expect(asked).toEqual([12, 12, "pizza", "", "12 monkeys"]);
  });

  test("gives the quote, without a gap for a game nobody knows", async () => {
    const outputs = { number: 12, text: "I'm not lost", game: "Minecraft", date: "29 Dec 2026", gameAndDate: "Minecraft | 29 Dec 2026" };
    expect(await get("12", { get: async () => QUOTE })).toMatchObject({ way: "path:done", outputs });
    expect(await get("12", { get: async () => ({ ...QUOTE, game: "" }) })).toMatchObject({ outputs: { gameAndDate: "29 Dec 2026" } });
    expect(await get("99", {})).toMatchObject({ ok: true, way: "path:missing", outputs: { number: null, text: "" } });
  });
});

describe("Save a quote", () => {
  const save = async (typed: string, twitch?: Record<string, unknown>, isFull = false) => {
    const added: QuoteValues[] = [];
    const add: Quotes["add"] = async (_user, values) => (added.push(values), isFull ? "full" : { ...QUOTE, ...values, number: 13 });
    return { result: await run(quoteSaveHandler, { text: "{{ event.text }}" }, typed, { add }, twitch), added };
  };

  test("with the game, and the day by the streamer's clock", async () => {
    const { result, added } = await save('"I am lost"');
    expect(result).toMatchObject({ ok: true, way: "path:done", outputs: { number: 13, text: "I am lost" } });
    expect(added).toEqual([{ text: "I am lost", game: "Minecraft", quoted_on: new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(new Date()) }]);
  });

  test("without the game when Twitch can't say it", async () => {
    const { result, added } = await save("Hi", { channels: { getChannelInformation: async () => Promise.reject(httpError(500)) } });
    expect(result).toMatchObject({ way: "path:done" });
    expect(added).toMatchObject([{ game: "" }]);
  });

  test("all of a long one, and never one with its end cut off", async () => {
    expect((await save("x".repeat(400))).added).toMatchObject([{ text: "x".repeat(400) }]);
    for (const typed of ["x".repeat(401), " "]) expect(await save(typed)).toMatchObject({ result: { ok: true, way: "path:refused" }, added: [] });
  });

  test("says so when there is no room", async () => {
    expect((await save("Hi", playing, true)).result).toMatchObject({ ok: true, way: "path:full" });
  });
});

test("Remove a quote takes a number, and nothing else", async () => {
  const removed: number[] = [];
  const remove: Quotes["remove"] = async (_user, number) => (removed.push(number), number === 12);
  const go = (typed: string) => run(quoteRemoveHandler, { number: "{{ event.text }}" }, typed, { remove });
  expect(await go("#12")).toMatchObject({ way: "path:done", outputs: { number: "12" } });
  expect(await go("13")).toMatchObject({ way: "path:missing" });
  for (const typed of ["", "pizza", "-1", "1.5", "99999999999"]) expect(await go(typed)).toMatchObject({ way: "path:missing" });
  expect(removed).toEqual([12, 13]);
});

test("every outcome has a way out on the step", () => {
  const waysOf = (type: string) => branchesOf({ type, config: {} }).map((way) => way.kind);
  expect(waysOf("quote.get")).toEqual(["path:done", "path:missing"]);
  expect(waysOf("quote.save")).toEqual(["path:done", "path:refused", "path:full"]);
  expect(waysOf("quote.remove")).toEqual(["path:done", "path:missing"]);
});
