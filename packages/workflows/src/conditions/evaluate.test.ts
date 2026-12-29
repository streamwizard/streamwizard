import { describe, expect, test } from "bun:test";
import { type Condition, ConditionSchema, conditionFields, evaluateCondition } from "./evaluate";

const scope = {
  event: { from: { name: "RaiderOne", login: "raiderone" }, viewers: 42, message: "Hello THERE", anon: null },
  steps: { send: { messageId: "m1" } },
};

const leaf = (field: string, op: string, value?: unknown) => ConditionSchema.parse({ field, op, value });

describe("evaluateCondition", () => {
  test("numbers compare numerically", () => {
    expect(evaluateCondition(leaf("event.viewers", "gte", 10), scope)).toBe(true);
    expect(evaluateCondition(leaf("event.viewers", "lt", 10), scope)).toBe(false);
    expect(evaluateCondition(leaf("event.viewers", "eq", "42"), scope)).toBe(true);
  });

  test("text compares without case", () => {
    expect(evaluateCondition(leaf("event.from.login", "eq", "RAIDERONE"), scope)).toBe(true);
    expect(evaluateCondition(leaf("event.message", "contains", "there"), scope)).toBe(true);
    expect(evaluateCondition(leaf("event.message", "starts_with", "hello"), scope)).toBe(true);
    expect(evaluateCondition(leaf("event.message", "ends_with", "hello"), scope)).toBe(false);
    expect(evaluateCondition(leaf("event.from.login", "in", ["a", "RaiderOne"]), scope)).toBe(true);
    expect(evaluateCondition(leaf("event.from.login", "not_in", ["a", "b"]), scope)).toBe(true);
  });

  test("a missing or null value only matches not_exists", () => {
    expect(evaluateCondition(leaf("event.nope", "neq", "x"), scope)).toBe(false);
    expect(evaluateCondition(leaf("event.anon", "eq", "x"), scope)).toBe(false);
    expect(evaluateCondition(leaf("event.anon", "not_exists"), scope)).toBe(true);
    expect(evaluateCondition(leaf("steps.send.messageId", "exists"), scope)).toBe(true);
  });

  test("\"is empty\" and \"has a value\": an empty text and one of only spaces are empty, 0 and false are values", () => {
    const values = { event: { none: "", spaces: " \n ", text: " hi ", zero: 0, no: false, anon: null } };
    const empty = (field: string) => [evaluateCondition(leaf(field, "not_exists"), values), evaluateCondition(leaf(field, "exists"), values)];
    for (const field of ["event.none", "event.spaces", "event.anon", "event.nope"]) expect([field, ...empty(field)]).toEqual([field, true, false]);
    for (const field of ["event.text", "event.zero", "event.no"]) expect([field, ...empty(field)]).toEqual([field, false, true]);
  });

  test("a number op on text never matches", () => {
    expect(evaluateCondition(leaf("event.message", "gt", 1), scope)).toBe(false);
  });

  test("groups: all, any, not", () => {
    const c = ConditionSchema.parse({
      all: [
        { field: "event.viewers", op: "gte", value: 10 },
        { not: { field: "event.from.login", op: "in", value: ["spambot"] } },
        { any: [{ field: "event.viewers", op: "gt", value: 1000 }, { field: "event.message", op: "contains", value: "hello" }] },
      ],
    });
    expect(evaluateCondition(c, scope)).toBe(true);
  });

  test("paths never reach the prototype chain", () => {
    expect(evaluateCondition(leaf("event.constructor", "exists"), scope)).toBe(false);
    expect(evaluateCondition(leaf("event.__proto__", "exists"), scope)).toBe(false);
  });
});

describe("ConditionSchema", () => {
  test("rejects unknown roots, ops and oversized trees", () => {
    expect(ConditionSchema.safeParse({ field: "process.env", op: "eq", value: 1 }).success).toBe(false);
    expect(ConditionSchema.safeParse({ field: "event.x", op: "matches", value: ".*" }).success).toBe(false);
    const wide = { any: Array.from({ length: 60 }, () => ({ field: "event.x", op: "exists" })) };
    expect(ConditionSchema.safeParse(wide).success).toBe(false);
    let deep: Condition = { field: "event.x", op: "exists" };
    for (let i = 0; i < 6; i++) deep = { not: deep };
    expect(ConditionSchema.safeParse(deep).success).toBe(false);
  });

  test("conditionFields lists every path", () => {
    const c = ConditionSchema.parse({ all: [{ field: "event.a", op: "exists" }, { not: { field: "steps.x.y", op: "exists" } }] });
    expect(conditionFields(c)).toEqual(["event.a", "steps.x.y"]);
  });
});

test("a built-in value in a condition is checked, not always false", () => {
  const scope = { event: {}, global: { random_number: 30, weekday: "Friday" } };
  expect(evaluateCondition({ field: "global.random_number", op: "lte", value: 50 }, scope)).toBe(true);
  expect(evaluateCondition({ field: "global.weekday", op: "eq", value: "Friday" }, scope)).toBe(true);
});

test("times of day compare as times, and never with a number", () => {
  const at = (time: string, op: "gt" | "gte" | "lt" | "lte", value: string | number) => evaluateCondition({ field: "global.time", op, value }, { global: { time } });
  expect([at("20:30", "gte", "20:00"), at("9:05", "lt", "10:00"), at("20:00", "gt", "20:00"), at("20:00", "lte", "20:00")]).toEqual([true, true, false, true]);
  expect([at("20:30", "gt", 5), at("20:30", "gt", "soon"), at("25:00", "gt", "20:00")]).toEqual([false, false, false]);
});

describe("yes or no", () => {
  const check = (field: string, op: "eq" | "neq", value: boolean | string, scope: unknown) => evaluateCondition({ field, op, value }, scope);

  test("a saved one that isn't there is a No; a missing event value still never matches", () => {
    expect(check("state.open", "eq", false, { state: { open: null } })).toBe(true);
    expect(check("state.open", "neq", true, { state: {} })).toBe(true);
    expect(check("viewer.greeted", "eq", true, { viewer: {} })).toBe(false);
    expect(check("event.isGift", "eq", false, { event: {} })).toBe(false);
  });

  test("the word matches too", () => {
    expect(check("state.open", "eq", "Yes", { state: { open: true } })).toBe(true);
    expect(check("state.open", "eq", "yes", { state: { open: false } })).toBe(false);
    expect(check("state.open", "neq", "maybe", { state: { open: false } })).toBe(true);
  });
});

describe("the roles of a Discord member", () => {
  const MOD = "900000000000000001";
  // The same number once it is rounded, and another role.
  const NEXT = "900000000000000002";
  const check = (op: "contains" | "not_contains", value: string | undefined, roles: unknown) => evaluateCondition({ field: "event.member.roles", op, value }, { event: { member: { roles } } });
  const mod = [{ id: MOD, name: "Moderator" }];

  test("a check finds a role by its id, never by part of it or by its name", () => {
    expect(check("contains", MOD, mod)).toBe(true);
    expect(check("not_contains", MOD, mod)).toBe(false);
    for (const other of [NEXT, "9000", "Moderator"]) {
      expect(check("contains", other, mod)).toBe(false);
      expect(check("not_contains", other, mod)).toBe(true);
    }
  });

  test("someone without roles doesn't have it", () => {
    expect(check("contains", MOD, [])).toBe(false);
    expect(check("not_contains", MOD, [])).toBe(true);
  });

  test("roles the bot didn't know, or no role picked, is never a yes", () => {
    for (const op of ["contains", "not_contains"] as const) {
      expect(check(op, MOD, null)).toBe(false);
      expect(check(op, MOD, undefined)).toBe(false);
      expect(check(op, undefined, mod)).toBe(false);
      expect(check(op, "", mod)).toBe(false);
    }
  });
});
