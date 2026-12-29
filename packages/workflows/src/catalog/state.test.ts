import { describe, expect, test } from "bun:test";
import { listVariables, numberVariables } from "../definition/variables";
import { madeKind, updateKind } from "../definition/saved-values";
import { fieldFor, fitUpdate, optionsFor, stateChannelUpdate, stateViewerUpdate, valueKey, valueName } from "./state";
import { visibleFields } from "./types";

describe("saved value names", () => {
  test("any name someone types becomes a valid key", () => {
    expect(["Death count", "  Raid-Count! ", "Café", "__x__", "💀"].map(valueKey)).toEqual(["death_count", "raid_count", "cafe", "x", ""]);
    expect(valueKey("a".repeat(63) + " b")).toBe("a".repeat(63));
  });

  test("a key reads as a name", () => {
    expect(valueName("death_count")).toBe("Death count");
  });
});

describe("Update a value", () => {
  const labels = (config: Record<string, unknown>) => visibleFields(stateChannelUpdate, config).map((f) => f.label);

  test("asks how much to increase or decrease, and for a new value otherwise", () => {
    expect(labels({})).toEqual(["Which value", "What to do", "How much"]);
    expect(labels({ action: "take" })).toEqual(["Which value", "What to do", "How much"]);
    expect(labels({ action: "set" })).toEqual(["Which value", "What to do", "New value"]);
  });

  test("only needs a value picked to work", () => {
    expect(stateChannelUpdate.config.safeParse({ ...stateChannelUpdate.initialConfig, key: "deaths" }).success).toBe(true);
    expect(stateViewerUpdate.config.parse({ ...stateViewerUpdate.initialConfig, key: "points" })).toMatchObject({ viewerId: "" });
    expect(stateChannelUpdate.config.safeParse({ key: "deaths", action: "add", value: "" }).success).toBe(false);
    for (const value of ["five", "1,000", "hello", "1 {{ event.viewers }}"]) {
      expect(stateChannelUpdate.config.safeParse({ key: "deaths", action: "add", value }).success).toBe(false);
    }
    expect(stateChannelUpdate.config.safeParse({ key: "deaths", action: "add", value: "{{ event.viewers }}" }).success).toBe(true);
    expect(stateChannelUpdate.config.safeParse({ key: "deaths", action: "set", value: "hello" }).success).toBe(true);
    expect(stateChannelUpdate.config.safeParse({ key: "deaths", action: "set", value: "" }).success).toBe(true);
  });

  test("the card says what it does in plain words", () => {
    expect(stateChannelUpdate.summary({ key: "deaths", action: "add", value: "1" })).toBe("Increase Deaths by 1");
    expect(stateViewerUpdate.summary({ viewerId: "", key: "points", action: "take", value: "50" })).toBe("Decrease their Points by 50");
    expect(stateChannelUpdate.summary({ key: "goal", action: "set", value: "500" })).toBe("Set Goal to 500");
  });
});

describe("what to do fits the value", () => {
  const field = stateChannelUpdate.fields.find((f) => f.key === "action");
  const offered = (kind: "number" | "string" | "boolean") => (field ? optionsFor(field, kind).map((o) => o.value) : []);

  test("numbers add up, text changes, a yes or no switches", () => {
    expect(offered("number")).toEqual(["add", "take", "set"]);
    expect(offered("string")).toEqual(["set"]);
    expect(offered("boolean")).toEqual(["yes", "no", "flip"]);
  });

  test("the chosen one stays listed, and an unknown value offers everything", () => {
    expect(field ? optionsFor(field, "boolean", "set").map((o) => o.value) : []).toEqual(["set", "yes", "no", "flip"]);
    expect(field ? optionsFor(field, null) : []).toHaveLength(6);
  });

  test("a number gets a number box for its new value, text a text box", () => {
    const value = visibleFields(stateChannelUpdate, { action: "set" }).find((f) => f.key === "value");
    if (!value || !field) throw new Error("no such setting");
    expect(fieldFor(value, "number")).toMatchObject({ label: "New value", oneNumber: true, min: 0 });
    expect(fieldFor(value, "string")).toBe(value);
    expect(fieldFor(value, null)).toBe(value);
    expect(fieldFor(field, "number").options?.map((o) => o.label)).toEqual(["Increase", "Decrease", "Set to"]);
  });

  test("picking another kind of value starts over with something it can do", () => {
    const start = { key: "x", action: "add", value: "1" };
    expect(fitUpdate(start, "number", "number")).toBe(start);
    expect(fitUpdate(start, "string", "number")).toEqual({ key: "x", action: "set", value: "" });
    expect(fitUpdate(start, "boolean", "number")).toEqual({ key: "x", action: "yes", value: "" });
    expect(fitUpdate({ key: "x", action: "set", value: "{{ event.from.name }}" }, "number", "string")).toEqual(start);
    // Get and Remove have nothing to fit.
    expect(fitUpdate({ key: "x" }, "boolean", "number")).toEqual({ key: "x" });
  });

  test("a yes or no needs nothing else, and reads plainly on the card", () => {
    const config = { key: "giveaway_open", action: "flip" as const };
    expect(stateChannelUpdate.config.safeParse(config).success).toBe(true);
    expect(visibleFields(stateChannelUpdate, config).map((f) => f.label)).toEqual(["Which value", "What to do"]);
    expect(stateChannelUpdate.summary({ ...config, value: "" })).toBe("Flip Giveaway open");
    expect(stateViewerUpdate.summary({ viewerId: "", key: "greeted", action: "yes", value: "" })).toBe("Set their Greeted to Yes");
  });

  test("the kind is the value's own, else only the step says what it makes", () => {
    const node = { id: "a", type: "state.viewer_update", config: { key: "greeted", action: "flip" } };
    const def = { schemaVersion: 1 as const, nodes: [node], edges: [] };
    expect(updateKind(node, def)).toBeNull();
    expect(madeKind(node)).toBe("boolean");
    expect(updateKind(node, def, { channel: [], viewer: [{ key: "greeted", label: "Greeted", type: "number" }] })).toBe("number");
  });
});

test("a value made by a step is offered right away, and Get gives its kind", () => {
  const variables = listVariables({
    schemaVersion: 1,
    nodes: [
      { id: "a", type: "state.channel_update", config: { key: "deaths", action: "add", value: "1" } },
      { id: "b", type: "state.channel_update", config: { key: "raider", action: "set", value: "{{ event.from.name }}" } },
      { id: "c", type: "state.channel_get", config: { key: "deaths" } },
    ],
    edges: [],
  });
  const type = (path: string) => variables.find((v) => v.path === path)?.type;
  expect(type("state.deaths")).toBe("number");
  expect(type("state.raider")).toBe("string");
  expect(type("steps.c.value")).toBe("number");
});

test("a number box offers numbers and what a viewer typed, and keeps the value already chosen", () => {
  const variables = listVariables({ schemaVersion: 1, nodes: [{ id: "t", type: "twitch.chat_message", config: { command: "!setdeaths" } }], edges: [] });
  const offered = numberVariables(variables).map((v) => v.path);
  expect(offered).toContain("event.args");
  expect(offered).toContain("global.random_number");
  expect(offered).not.toContain("event.text");
  expect(numberVariables(variables, "event.text").map((v) => v.path)).toContain("event.text");
});
