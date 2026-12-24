import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

let owner: () => Promise<string | null>;
let reported: string[];
const writes: [string, string[]][] = [];

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realOwner = await import("@repo/supabase/queries/users/broadcaster-user");
mock.module("@repo/supabase/queries/users/broadcaster-user", () => ({ ...realOwner, resolveBroadcasterUserId: () => owner() }));
const realBroadcasterError = await import("@repo/supabase/queries/users/broadcaster-error");
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  ...realBroadcasterError,
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => void reported.push(context),
}));

const { setStreamUserState, userStateService } = await import("@/lib/user-state");
spyOn(userStateService, "resetStreamStates").mockResolvedValue(undefined as never);
spyOn(userStateService, "setMany").mockImplementation((async (userId: string, entries: { key: string }[]) => {
  writes.push([userId, entries.map((entry) => entry.key)]);
}) as never);

beforeEach(() => {
  reported = [];
  writes.length = 0;
});
afterAll(() => mock.restore());

const stream = { id: "s1", startedAt: "2026-09-20T10:00:00.000Z" };

describe("setStreamUserState", () => {
  test("writes the stream to the channel owner's state", async () => {
    owner = async () => "u1";
    await setStreamUserState("b1", stream);
    expect(writes).toEqual([["u1", ["sys.stream_id", "sys.stream_started_at", "sys.is_live"]]]);
    expect(reported).toEqual([]);
  });

  test("a channel without an account has no state, which is nothing to report", async () => {
    owner = async () => null;
    await setStreamUserState("b1", stream);
    expect(writes).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("an owner that can't be read is reported", async () => {
    owner = async () => {
      throw new Error("upstream timeout");
    };
    await setStreamUserState("b1", stream);
    expect(writes).toEqual([]);
    expect(reported).toEqual(["user-state.stream-lifecycle-write"]);
  });
});
