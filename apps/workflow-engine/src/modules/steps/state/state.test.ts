import { describe, expect, test } from "bun:test";
import { StateRefusedError, StepError, type StepServices } from "../types";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import { channelGetHandler, channelRemoveHandler, channelUpdateHandler } from "./channel";
import { fakeState } from "./fake-state";
import { asTested } from "../../state/tested";
import { stateCall } from "./values";
import { leaderboardText, viewerGetHandler, viewerTopHandler, viewerUpdateHandler } from "./viewer";

/** The raid sample's raider is 67890 ("SampleViewer"). */
const RAIDER = { id: "67890", name: "SampleViewer" };

function setup(seed: Parameters<typeof fakeState>[0] = {}) {
  const fake = fakeState(seed);
  const services: StepServices = { ...servicesWith({}), state: fake.state };
  return { ...fake, services };
}

describe("channel values", () => {
  test("Increase writes once with the step's op id and outputs the new value", async () => {
    const { services, writes } = setup({ channel: { deaths: 4 } });
    const result = await channelUpdateHandler.run({ config: { key: "deaths", action: "add", value: "1" }, scope, ctx: { ...ctx, idempotencyKey: "run:2" }, services });
    expect(result).toEqual({ ok: true, message: "Deaths is now 5", outputs: { value: 5 } });
    expect(writes).toEqual([{ op: "increment", key: "deaths", value: 1, opId: "run:2" }]);
  });

  test("Increase takes a number from the event", async () => {
    const { services } = setup();
    const result = await channelUpdateHandler.run({ config: { key: "raiders", action: "add", value: "{{ event.viewers }}" }, scope, ctx, services });
    expect(result).toMatchObject({ ok: true, outputs: { value: 42 } });
  });

  test("Decrease subtracts", async () => {
    const { services, writes } = setup({ channel: { lives: 5 } });
    const result = await channelUpdateHandler.run({ config: { key: "lives", action: "take", value: "2" }, scope, ctx, services });
    expect(result).toMatchObject({ ok: true, outputs: { value: 3 } });
    expect(writes[0]).toMatchObject({ op: "increment", value: -2 });
  });

  test("Increase refuses text that isn't a number", async () => {
    const { services } = setup();
    expect(channelUpdateHandler.run({ config: { key: "deaths", action: "add", value: "{{ event.from.name }}" }, scope, ctx, services })).rejects.toBeInstanceOf(StepError);
  });

  test("Set to keeps numbers, and a value made as text stays text", async () => {
    const { services, channel } = setup({ channelSettings: { answer: { type: "text" } } });
    await channelUpdateHandler.run({ config: { key: "goal", action: "set", value: "500" }, scope, ctx, services });
    await channelUpdateHandler.run({ config: { key: "raider", action: "set", value: "{{ event.from.name }}" }, scope, ctx, services });
    await channelUpdateHandler.run({ config: { key: "answer", action: "set", value: "42" }, scope, ctx, services });
    expect(Object.fromEntries(channel)).toEqual({ goal: 500, raider: "SampleViewer", answer: "42" });
  });

  test("a value made as a number or yes/no refuses another kind, the same in a real run and a Try it", async () => {
    for (const test of [false, true]) {
      const { services, writes } = setup({ channel: { deaths: 4, open: true }, channelSettings: { deaths: { type: "number" }, open: { type: "boolean" } } });
      const run = (key: string, action: "set" | "yes", value = "") =>
        channelUpdateHandler.run({ config: { key, action, value }, scope, ctx: { ...ctx, test }, services });
      await expect(run("deaths", "set", "{{ event.from.name }}")).rejects.toMatchObject({ retryable: false, userMessage: 'This value is a number, and "SampleViewer" isn\'t one.' });
      await expect(run("deaths", "yes")).rejects.toThrow("isn't a Yes or No");
      await expect(run("open", "set", "5")).rejects.toThrow("is a Yes or No");
      expect(writes).toEqual([]);
      expect(await run("deaths", "set", "{{ event.viewers }}")).toMatchObject({ outputs: { value: 42 } });
    }
  });

  test("a Try it run reads but doesn't write", async () => {
    const { services, writes } = setup({ channel: { deaths: 4 } });
    const change = await channelUpdateHandler.run({ config: { key: "deaths", action: "add", value: "2" }, scope, ctx: { ...ctx, test: true }, services });
    const clear = await channelRemoveHandler.run({ config: { key: "deaths" }, scope, ctx: { ...ctx, test: true }, services });
    expect(change).toEqual({ ok: true, message: "Would change Deaths to 6", outputs: { value: 6 } });
    expect(clear).toMatchObject({ ok: true, message: "Would remove Deaths" });
    expect(writes).toEqual([]);
  });

  test("a Try it stops at 0 when the value can't go below 0, like the database", async () => {
    const { services } = setup({ channel: { deaths: 1, score: 1 }, channelSettings: { deaths: { allowNegative: false } } });
    const run = (key: string, action: "take" | "set", value: string) =>
      channelUpdateHandler.run({ config: { key, action, value }, scope, ctx: { ...ctx, test: true }, services });
    expect(await run("deaths", "take", "3")).toEqual({ ok: true, message: "Would change Deaths to 0", outputs: { value: 0 } });
    expect(await run("deaths", "set", "-4")).toMatchObject({ outputs: { value: 0 } });
    expect(await run("score", "take", "3")).toMatchObject({ outputs: { value: -2 } });
  });

  test("adding to text fails the same way in a real run and a Try it", async () => {
    for (const test of [false, true]) {
      const { services } = setup({ channel: { game: "Celeste" } });
      const run = channelUpdateHandler.run({ config: { key: "game", action: "add", value: "1" }, scope, ctx: { ...ctx, test }, services });
      await expect(run).rejects.toThrow("isn't a number");
    }
  });

  test("a long text is cut in the history line without half an emoji", async () => {
    const text = `${"x".repeat(59)}\u{1F389} and more`;
    const { services } = setup({ channel: { said: text } });
    const cut = "x".repeat(59);
    expect(await channelUpdateHandler.run({ config: { key: "said", action: "set", value: text }, scope, ctx, services })).toEqual({ ok: true, message: `Said is now ${cut}`, outputs: { value: text } });
    expect(await channelGetHandler.run({ config: { key: "said" }, scope, ctx, services })).toMatchObject({ message: `Said is ${cut}`, outputs: { value: text } });
  });

  test("Get outputs the value and whether there is one", async () => {
    const { services } = setup({ channel: { game: { name: "Celeste" } } });
    expect(await channelGetHandler.run({ config: { key: "game" }, scope, ctx, services })).toMatchObject({ outputs: { value: '{"name":"Celeste"}', exists: true } });
    expect(await channelGetHandler.run({ config: { key: "nope" }, scope, ctx, services })).toMatchObject({ outputs: { value: null, exists: false } });
  });
});

describe("yes or no", () => {
  const update = { key: "open", value: "" };

  test("Set to Yes and No, and Flip", async () => {
    const { services, writes, channel } = setup();
    const run = (action: "yes" | "no" | "flip") => channelUpdateHandler.run({ config: { ...update, action }, scope, ctx: { ...ctx, idempotencyKey: `run:${action}` }, services });
    expect(await run("yes")).toEqual({ ok: true, message: "Open is now Yes", outputs: { value: true } });
    expect(await run("flip")).toEqual({ ok: true, message: "Open is now No", outputs: { value: false } });
    expect(await run("no")).toMatchObject({ message: "Open is now No" });
    expect(writes[1]).toEqual({ op: "toggle", key: "open", opId: "run:flip" });
    expect(channel.get("open")).toBe(false);
  });

  test("a Try it says what a flip gives and writes nothing", async () => {
    const { services, writes } = setup({ channel: { open: true, deaths: 3 } });
    const flip = (key: string) => channelUpdateHandler.run({ config: { key, action: "flip", value: "" }, scope, ctx: { ...ctx, test: true }, services });
    expect(await flip("open")).toEqual({ ok: true, message: "Would change Open to No", outputs: { value: false } });
    expect(await flip("new_one")).toMatchObject({ outputs: { value: true } });
    await expect(flip("deaths")).rejects.toThrow("isn't a Yes or No");
    expect(writes).toEqual([]);
  });

  test("flipping a number fails in a real run too", async () => {
    const { services } = setup({ channel: { deaths: 3 } });
    const run = channelUpdateHandler.run({ config: { key: "deaths", action: "flip", value: "" }, scope, ctx, services });
    await expect(run).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't a Yes or No") });
  });

  test("copying a yes or no keeps it one; in a longer text it's the word", async () => {
    const { services, channel } = setup();
    const withLive = { ...scope, steps: { s: { live: true } } };
    const set = (key: string, value: string) => channelUpdateHandler.run({ config: { key, action: "set", value }, scope: withLive, ctx, services });
    await set("copy", "{{ steps.s.live }}");
    await set("line", "Live: {{ steps.s.live }}");
    expect(Object.fromEntries(channel)).toEqual({ copy: true, line: "Live: Yes" });
  });

  test("a test run reads its earlier changes, for the channel and that viewer only", async () => {
    const { state } = setup({ channel: { open: true, deaths: 3 }, viewerKeys: { points: { valueType: "number", defaultValue: 10 } } });
    const tested = asTested(state, [
      { key: "open", viewerId: null, value: false },
      { key: "deaths", viewerId: null },
      { key: "points", viewerId: "1", value: 25 },
      { key: "points", viewerId: "2", value: 30 },
      { key: "points", viewerId: "2" },
    ]);
    expect([await tested.channel.get("u", "open"), await tested.channel.get("u", "deaths")]).toEqual([false, null]);
    expect(await tested.viewer.get("u", "points", "1")).toEqual({ value: 25, exists: true });
    expect(await tested.viewer.get("u", "points", "2")).toEqual({ value: 10, exists: false });
    expect(await tested.viewer.get("u", "points", "3")).toEqual({ value: 10, exists: false });
  });

  test("each viewer has their own", async () => {
    const { services, viewers } = setup({ viewerKeys: { greeted: { valueType: "boolean", defaultValue: false }, points: { valueType: "number", defaultValue: 0 } } });
    const run = (key: string, action: "yes" | "no" | "flip" | "set", value = "") =>
      viewerUpdateHandler.run({ config: { viewerId: "", key, action, value }, scope, ctx: { ...ctx, person: RAIDER }, services });
    expect(await run("greeted", "flip")).toEqual({ ok: true, message: "Their Greeted is now Yes", outputs: { value: true } });
    expect(await run("greeted", "no")).toMatchObject({ outputs: { value: false } });
    expect(await run("greeted", "set", "Yes")).toMatchObject({ outputs: { value: true } });
    expect(viewers.get("greeted:67890")).toEqual({ value: true, name: "SampleViewer" });
    await expect(run("greeted", "set", "maybe")).rejects.toThrow("Yes or No");
    await expect(run("points", "yes")).rejects.toThrow("isn't a Yes or No");
  });
});

describe("viewer values", () => {
  const keys = { points: { valueType: "number" as const, defaultValue: 10 }, game: { valueType: "text" as const, defaultValue: "" } };

  test("a Try it stops a viewer at 0 too, unless the value can go below 0", async () => {
    const { services } = setup({ viewerKeys: { ...keys, debt: { ...keys.points, allowNegative: true } } });
    const run = (key: string, action: "take" | "set") =>
      viewerUpdateHandler.run({ config: { viewerId: "", key, action, value: action === "take" ? "25" : "-15" }, scope, ctx: { ...ctx, person: RAIDER, test: true }, services });
    expect(await run("points", "take")).toMatchObject({ outputs: { value: 0 } });
    expect(await run("points", "set")).toMatchObject({ outputs: { value: 0 } });
    expect(await run("debt", "take")).toMatchObject({ outputs: { value: -15 } });
    expect(await run("debt", "set")).toMatchObject({ outputs: { value: -15 } });
  });

  test("Increase starts from the default and saves the event's name", async () => {
    const { services, viewers } = setup({ viewerKeys: keys });
    const result = await viewerUpdateHandler.run({
      config: { viewerId: "{{ event.from.id }}", key: "points", action: "add", value: "100" },
      scope,
      ctx: { ...ctx, person: RAIDER },
      services,
    });
    expect(result).toMatchObject({ ok: true, outputs: { value: 110 } });
    expect(viewers.get("points:67890")).toEqual({ value: 110, name: "SampleViewer" });
  });

  test("a viewer who isn't the event's keeps the saved name", async () => {
    const { services, writes } = setup({ viewerKeys: keys });
    await viewerUpdateHandler.run({ config: { viewerId: "555", key: "game", action: "set", value: "Celeste" }, scope, ctx: { ...ctx, person: RAIDER }, services });
    expect(writes[0]).toMatchObject({ viewerId: "555", value: "Celeste" });
  });

  test("a number value refuses text", async () => {
    const { services } = setup({ viewerKeys: keys });
    expect(viewerUpdateHandler.run({ config: { viewerId: "555", key: "points", action: "set", value: "lots" }, scope, ctx, services })).rejects.toBeInstanceOf(StepError);
  });

  test("a deleted viewer value fails with a note", async () => {
    const { services } = setup();
    const run = viewerUpdateHandler.run({ config: { viewerId: "555", key: "points", action: "set", value: "1" }, scope, ctx, services });
    expect(run).rejects.toMatchObject({ retryable: false, note: "viewer_value_missing" });
  });

  test("an empty Whose is the viewer the event is about", async () => {
    const { services, viewers } = setup({ viewerKeys: keys });
    await viewerUpdateHandler.run({ config: { viewerId: "", key: "points", action: "take", value: "4" }, scope, ctx: { ...ctx, person: RAIDER }, services });
    expect(viewers.get("points:67890")).toEqual({ value: 6, name: "SampleViewer" });
  });

  test("adding to a text value explains what to do instead", async () => {
    const { services } = setup({ viewerKeys: keys });
    const run = viewerUpdateHandler.run({ config: { viewerId: "555", key: "game", action: "add", value: "1" }, scope, ctx: { ...ctx, test: true }, services });
    expect(run).rejects.toThrow("isn't a number");
  });

  test("no viewer skips the step", async () => {
    const { services } = setup({ viewerKeys: keys });
    expect(await viewerGetHandler.run({ config: { viewerId: "", key: "points" }, scope, ctx, services })).toEqual({ skip: "There was no viewer to use." });
  });

  test("Get reads the default for a viewer without a value", async () => {
    const { services } = setup({ viewerKeys: keys });
    expect(await viewerGetHandler.run({ config: { viewerId: "555", key: "points" }, scope, ctx, services })).toMatchObject({ outputs: { value: 10, exists: false } });
  });

  test("Top lists the highest first as one line", async () => {
    const { services } = setup({ viewerKeys: keys });
    await viewerUpdateHandler.run({ config: { viewerId: "1", key: "points", action: "set", value: "15" }, scope, ctx: { ...ctx, person: { id: "1", name: "Alice" } }, services });
    await viewerUpdateHandler.run({ config: { viewerId: "2", key: "points", action: "set", value: "40" }, scope, ctx: { ...ctx, person: { id: "2", name: "Bob" } }, services });
    const result = await viewerTopHandler.run({ config: { key: "points", count: 3 }, scope, ctx, services });
    expect(result).toEqual({ ok: true, message: "Top 2 by Points", outputs: { text: "1. Bob 40, 2. Alice 15", firstName: "Bob", firstValue: 40, count: 2 } });
  });

  test("leaderboard text names unknown viewers", () => {
    expect(leaderboardText([{ viewerName: null, value: 3 }])).toBe("1. someone 3");
  });
});

describe("helpers", () => {
  test("a database refusal fails without retry, anything else retries", async () => {
    expect(stateCall(async () => { throw new StateRefusedError("key_limit"); })).rejects.toMatchObject({ retryable: false, note: "state_limit" });
    expect(stateCall(async () => { throw new Error("connection reset"); })).rejects.toMatchObject({ retryable: true });
  });
});
