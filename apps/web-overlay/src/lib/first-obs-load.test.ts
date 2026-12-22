import { describe, expect, it } from "bun:test";
import { createFirstObsLoadCheck } from "./first-obs-load";

function setup(loadedBefore: Set<string>, fail = false) {
  const errors: unknown[] = [];
  let lookups = 0;
  const check = createFirstObsLoadCheck({
    hasLoadedBefore: async (userId) => {
      lookups += 1;
      if (fail) throw new Error("db down");
      return loadedBefore.has(userId);
    },
    onError: (error) => errors.push(error),
  });
  return { check, errors, lookups: () => lookups };
}

describe("createFirstObsLoadCheck", () => {
  it("says first for an account with no earlier OBS load", async () => {
    const { check } = setup(new Set());
    expect(await check.isFirst("user-1")).toBe(true);
  });

  it("says not first for an account that loaded before, and stops asking", async () => {
    const { check, lookups } = setup(new Set(["user-1"]));
    expect(await check.isFirst("user-1")).toBe(false);
    expect(await check.isFirst("user-1")).toBe(false);
    expect(lookups()).toBe(1);
  });

  it("never says first again once the account is marked live", async () => {
    const { check, lookups } = setup(new Set());
    expect(await check.isFirst("user-1")).toBe(true);
    check.markLive("user-1");
    expect(await check.isFirst("user-1")).toBe(false);
    expect(lookups()).toBe(1);
  });

  it("asks again when the first load was not marked (its write failed)", async () => {
    const { check } = setup(new Set());
    expect(await check.isFirst("user-1")).toBe(true);
    expect(await check.isFirst("user-1")).toBe(true);
  });

  it("reports a failed lookup and answers not first", async () => {
    const { check, errors } = setup(new Set(), true);
    expect(await check.isFirst("user-1")).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
