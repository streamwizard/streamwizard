import { describe, expect, test } from "bun:test";
import { clearExpiredSceneOverride, pinnedStreamKey, selectEnabledAutoSwitcherConfigs } from "./auto-switcher";

/** A PostgREST builder that records every call and resolves to `result`. */
function fakeClient(result: { data: unknown; error: unknown }) {
  const calls: unknown[][] = [];
  const builder: Record<string, unknown> = {};
  for (const name of ["from", "update", "select", "eq", "not", "lte", "limit", "maybeSingle"]) {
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

describe("pinnedStreamKey", () => {
  test("gives the user's key with the name it has now", async () => {
    const { client, calls } = fakeClient({ data: { label: "Cam A" }, error: null });
    expect((await pinnedStreamKey(client, "user-1", "k1")).pin).toEqual({ pinned_stream_key_id: "k1", pinned_stream_key_label: "Cam A" });
    expect(calls).toContainEqual(["eq", "user_id", "user-1"]);
    expect(calls).toContainEqual(["eq", "id", "k1"]);
  });

  test("no camera is an empty pin, without a look in the database", async () => {
    const { client, calls } = fakeClient({ data: null, error: null });
    expect((await pinnedStreamKey(client, "user-1", null)).pin).toEqual({ pinned_stream_key_id: null, pinned_stream_key_label: null });
    expect(calls).toEqual([]);
  });

  test("a key they don't have is missing, a failed read isn't", async () => {
    const error = { message: "down" };
    expect(await pinnedStreamKey(fakeClient({ data: null, error: null }).client, "user-1", "k2")).toEqual({ pin: null, problem: "missing", error: null });
    expect(await pinnedStreamKey(fakeClient({ data: null, error }).client, "user-1", "k1")).toEqual({ pin: null, problem: "failed", error });
  });
});

describe("selectEnabledAutoSwitcherConfigs", () => {
  /** A PostgREST builder whose `.range(from, to)` answers with that slice of `rows`, or with `error`. */
  function pagedClient(rows: { user_id: string }[], error: unknown = null) {
    const calls: unknown[][] = [];
    let page: { data: unknown; error: unknown } = { data: [], error: null };
    const builder: Record<string, unknown> = {};
    for (const name of ["from", "select", "eq", "order"]) {
      builder[name] = (...args: unknown[]) => {
        calls.push([name, ...args]);
        return builder;
      };
    }
    builder.range = (from: number, to: number) => {
      calls.push(["range", from, to]);
      page = error ? { data: null, error } : { data: rows.slice(from, to + 1), error: null };
      return builder;
    };
    builder.then = (resolve: (v: unknown) => unknown) => resolve(page);
    return { client: builder as never, calls };
  }

  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ user_id: `user-${i}` }));

  test("reads past one page, so nobody is missing from the list", async () => {
    const { client, calls } = pagedClient(rows(1001));
    const { data, error } = await selectEnabledAutoSwitcherConfigs(client);
    expect(error).toBeNull();
    expect(data).toHaveLength(1001);
    expect(calls).toContainEqual(["eq", "enabled", true]);
    // A stable order, or rows could repeat or go missing between pages.
    expect(calls).toContainEqual(["order", "user_id"]);
    expect(calls.filter((c) => c[0] === "range")).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
  });

  test("a failed page throws instead of giving a short list", async () => {
    const { client } = pagedClient([], { message: "boom" });
    await expect(selectEnabledAutoSwitcherConfigs(client)).rejects.toEqual({ message: "boom" });
  });
});
