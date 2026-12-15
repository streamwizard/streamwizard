import { describe, expect, test } from "bun:test";
import { clearExpiredSceneOverride, selectStreamKeyIdByLabel } from "./auto-switcher";

/** A PostgREST builder that records every call and resolves to `result`. */
function fakeClient(result: { data: unknown; error: unknown }) {
  const calls: unknown[][] = [];
  const builder: Record<string, unknown> = {};
  for (const name of ["from", "update", "select", "eq", "not", "lte", "limit"]) {
    builder[name] = (...args: unknown[]) => {
      calls.push([name, ...args]);
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => unknown) => resolve(result);
  return { client: builder as never, calls };
}

describe("clearExpiredSceneOverride", () => {
  test("clears only a hold whose expiry has passed, in the same statement", async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    const now = new Date("2026-12-15T12:00:00.000Z");
    await clearExpiredSceneOverride(client, "user-1", now);
    expect(calls).toContainEqual(["eq", "user_id", "user-1"]);
    // A hold without expiry, or one the user set after this one, is never matched.
    expect(calls).toContainEqual(["not", "override_expires_at", "is", null]);
    expect(calls).toContainEqual(["lte", "override_expires_at", "2026-12-15T12:00:00.000Z"]);
  });
});

describe("selectStreamKeyIdByLabel", () => {
  test("one active key with the label gives its id", async () => {
    const { client, calls } = fakeClient({ data: [{ id: "k1" }], error: null });
    expect(await selectStreamKeyIdByLabel(client, "user-1", "Cam A")).toEqual({ data: "k1", error: null });
    expect(calls).toContainEqual(["eq", "is_active", true]);
    expect(calls).toContainEqual(["eq", "user_id", "user-1"]);
  });

  test("two keys with the label give no pin", async () => {
    const { client } = fakeClient({ data: [{ id: "k1" }, { id: "k2" }], error: null });
    expect((await selectStreamKeyIdByLabel(client, "user-1", "Cam A")).data).toBeNull();
  });

  test("none gives no pin", async () => {
    const { client } = fakeClient({ data: [], error: null });
    expect((await selectStreamKeyIdByLabel(client, "user-1", "Cam A")).data).toBeNull();
  });
});
