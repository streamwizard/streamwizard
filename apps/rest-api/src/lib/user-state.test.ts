import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

let writeFails: boolean;
let reported: unknown[][];
const writes: [string, string[]][] = [];

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string, extra: unknown) => void reported.push([context, extra]),
}));

const { setStreamUserState, userStateService } = await import("@/lib/user-state");
spyOn(userStateService, "resetStreamStates").mockResolvedValue(undefined as never);
spyOn(userStateService, "setMany").mockImplementation((async (userId: string, entries: { key: string }[]) => {
  if (writeFails) throw new Error("upstream timeout");
  writes.push([userId, entries.map((entry) => entry.key)]);
}) as never);

beforeEach(() => {
  reported = [];
  writeFails = false;
  writes.length = 0;
});
afterAll(() => mock.restore());

const stream = { id: "s1", startedAt: "2026-09-20T10:00:00.000Z" };

describe("setStreamUserState", () => {
  test("writes the stream to the channel owner's state", async () => {
    await setStreamUserState("u1", stream);
    expect(writes).toEqual([["u1", ["sys.stream_id", "sys.stream_started_at", "sys.is_live"]]]);
    expect(reported).toEqual([]);
  });

  test("a write that fails is reported under the owner, not thrown", async () => {
    writeFails = true;
    await setStreamUserState("u1", stream);
    expect(writes).toEqual([]);
    expect(reported).toEqual([["user-state.stream-lifecycle-write", { userId: "u1", streamId: "s1" }]]);
  });
});
