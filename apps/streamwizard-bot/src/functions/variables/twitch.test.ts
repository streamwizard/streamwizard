import { expect, test } from "bun:test";
import type { TwitchApi } from "@repo/twitch-api";
import { type TwitchContext, TwitchVariableResolvers } from "./twitch";

test("follow_age is empty when Twitch doesn't answer the follow check", async () => {
  const twitchApi = { followers: { getFollowInfo: async () => Promise.reject(new Error("503")) } } as unknown as TwitchApi;
  const context = { twitchApi, event: { chatter_user_id: "67890" } } as unknown as TwitchContext;
  expect(await TwitchVariableResolvers.follow_age?.(context)).toBe("");
});
