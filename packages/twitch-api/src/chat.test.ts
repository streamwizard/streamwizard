import { expect, mock, test } from "bun:test";
import axios, { type InternalAxiosRequestConfig } from "axios";

/* Where the chat calls put their ids, through a fake adapter so no request leaves the process. */

mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => ({ access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() }),
  getChannelAccessToken: async () => "user",
  getStoredChannelTokens: async () => ({ accessToken: "user", refreshToken: "refresh", refreshTokenCiphertext: "c" }),
  getNewerChannelAccessToken: async () => null,
  storeRefreshedChannelTokens: async () => "user",
  updateTwitchAppToken: async () => {},
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));

const { TwitchChatClient } = await import("./chat");

test("shoutouts and announcements send their ids in the query, as Twitch documents", async () => {
  const sent: InternalAxiosRequestConfig[] = [];
  axios.defaults.adapter = async (config) => (sent.push(config), { status: 204, statusText: "", headers: {}, config, data: "" });
  const chat = new TwitchChatClient("1");
  await chat.sendShoutout("2");
  await chat.sendAnnouncement("Hi", "blue");
  expect(sent.map((c) => c.params)).toEqual([
    { from_broadcaster_id: "1", to_broadcaster_id: "2", moderator_id: "1" },
    { broadcaster_id: "1", moderator_id: "1" },
  ]);
  expect(sent.map((c) => c.data ?? null)).toEqual([null, JSON.stringify({ message: "Hi", color: "blue" })]);
});
