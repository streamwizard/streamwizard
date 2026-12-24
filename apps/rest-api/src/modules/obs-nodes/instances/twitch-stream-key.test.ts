import { afterAll, beforeEach, expect, it, mock, spyOn } from "bun:test";
import * as sentry from "@repo/sentry";

let twitchLink: () => string | null;
/** What the read of the token's Twitch permissions answers. */
let scopesRead: { data: { twitch_scopes: string[] } | null; error: Error | null };
const fetchKey = mock(async () => "live_1001_key");

// Spread the real exports: bun shares module mocks across test files.
const realSupabase = { ...(await import("@repo/supabase")) };
mock.module("@repo/supabase", () => ({
  ...realSupabase,
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => scopesRead }) }) }) },
}));
const realUsers = { ...(await import("@repo/supabase/queries/users/user")) };
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUsers,
  getTwitchUserIdByUserId: async () => twitchLink(),
}));
const realTwitch = { ...(await import("@repo/twitch-api")) };
mock.module("@repo/twitch-api", () => ({
  ...realTwitch,
  TwitchApi: class {
    streams = { getStreamKey: fetchKey };
  },
}));
const report = spyOn(sentry, "reportError");
afterAll(() => {
  report.mockRestore();
  mock.module("@repo/twitch-api", () => realTwitch);
});

const { getStreamKeyForUser } = await import("./twitch-stream-key");

beforeEach(() => {
  twitchLink = () => "1001";
  scopesRead = { data: { twitch_scopes: ["channel:read:stream_key"] }, error: null };
  fetchKey.mockClear();
  report.mockReset().mockReturnValue(undefined);
});

it("says no_integration for a user without a Twitch link", async () => {
  twitchLink = () => null;
  expect(await getStreamKeyForUser("user-1")).toEqual({ key: null, reason: "no_integration" });
});

it("says error when the Twitch link can't be read, so the node still boots", async () => {
  twitchLink = () => {
    throw new Error("db down");
  };
  expect(await getStreamKeyForUser("user-1")).toEqual({ key: null, reason: "error" });
});

it("says scope_missing without asking Twitch for the key", async () => {
  scopesRead = { data: { twitch_scopes: ["user:read:email"] }, error: null };
  expect(await getStreamKeyForUser("user-1")).toEqual({ key: null, reason: "scope_missing" });
  expect(fetchKey).not.toHaveBeenCalled();
});

it("lets Twitch decide, and reports it, when the permissions can't be read", async () => {
  const failed = new Error("db down");
  scopesRead = { data: null, error: failed };
  expect(await getStreamKeyForUser("user-1")).toEqual({ key: "live_1001_key", reason: "granted" });
  expect(report.mock.calls).toEqual([[failed, "obs-nodes.stream-key-scopes", { userId: "user-1" }]]);
});
