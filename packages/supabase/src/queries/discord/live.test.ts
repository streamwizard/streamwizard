import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { claimLivePost, STALE_CLAIM_MS } from "./live";

/** Builder chain that records calls; each maybeSingle() answers with the next queued result. */
function fakeClient(results: unknown[]) {
  const calls: unknown[][] = [];
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "upsert", "update", "select", "eq", "is", "lt"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return chain;
    };
  }
  chain.maybeSingle = async () => results.shift();
  return { client: chain as unknown as SupabaseClient<Database>, calls };
}

const row = {
  broadcaster_id: "b1",
  stream_id: "s1",
  channel_id: "c1",
  user_login: "l",
  user_name: "n",
  started_at: "2026-12-08T10:00:00.000Z",
};
const now = new Date("2026-12-08T12:00:00.000Z");

describe("claimLivePost", () => {
  test("a fresh stream is claimed by the insert", async () => {
    const { client, calls } = fakeClient([{ data: { id: "p1" }, error: null }]);
    expect(await claimLivePost(client, row, now)).toEqual({ id: "p1" });
    expect(calls.some(([m]) => m === "update")).toBe(false);
  });

  test("an existing claim is taken over only when it is stale and has no message", async () => {
    const { client, calls } = fakeClient([{ data: null, error: null }, { data: { id: "p0" }, error: null }]);
    expect(await claimLivePost(client, row, now)).toEqual({ id: "p0" });
    expect(calls).toContainEqual(["is", "message_id", null]);
    expect(calls).toContainEqual(["lt", "posted_at", new Date(now.getTime() - STALE_CLAIM_MS).toISOString()]);
  });

  test("a live claim held by another delivery stops this one", async () => {
    const { client } = fakeClient([{ data: null, error: null }, { data: null, error: null }]);
    expect(await claimLivePost(client, row, now)).toBeNull();
  });
});
