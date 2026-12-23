import { expect, it, mock } from "bun:test";

let twitchLink: () => string | null;

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUsers = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUsers,
  getTwitchUserIdByUserId: async () => twitchLink(),
}));

const { getStreamKeyForUser } = await import("./twitch-stream-key");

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
