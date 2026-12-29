import { beforeEach, describe, expect, mock, test } from "bun:test";
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";

/* Reads that take up to 100 ids, as they leave for Twitch: a fake adapter, so no request leaves the process. */

process.env.TWITCH_CLIENT_ID = "test-client-id";
process.env.TWITCH_CLIENT_SECRET = "test-client-secret";

mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => ({ access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() }),
  getChannelAccessToken: async () => "user",
  getStoredChannelTokens: async () => ({ accessToken: "user", refreshToken: "refresh", refreshTokenCiphertext: "c" }),
  getNewerChannelAccessToken: async () => null,
  storeRefreshedChannelTokens: async () => "user",
  updateTwitchAppToken: async () => {},
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));

const { TwitchApi } = await import("./index");
const twitch = new TwitchApi("1");

let sent: InternalAxiosRequestConfig[] = [];
let answer: { status: number; data: unknown };
beforeEach(() => {
  sent = [];
  answer = { status: 200, data: { data: [] } };
  axios.defaults.adapter = async (config) => {
    sent.push(config);
    const response = { ...answer, statusText: "", headers: {}, config };
    if (answer.status >= 400) throw new AxiosError(`Request failed with status code ${answer.status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response);
    return response;
  };
});

type Read = (ids: string[]) => Promise<unknown[]>;
const reads: [name: string, read: Read, token: string, query: string][] = [
  ["getStreamsByIds", (ids) => twitch.streams.getStreamsByIds(ids), "app", "/streams?user_id=2&user_id=3&type=live&first=100"],
  ["getClipsByIds", (ids) => twitch.clips.getClipsByIds(ids), "app", "/clips?id=2&id=3"],
  ["getSubscribersAmong", (ids) => twitch.subscriptions.getSubscribersAmong(ids), "user", "/subscriptions?broadcaster_id=1&user_id=2&user_id=3&first=100"],
  ["getVipsAmong", (ids) => twitch.moderation.getVipsAmong(ids), "user", "/channels/vips?broadcaster_id=1&user_id=2&user_id=3"],
  ["getModeratorsAmong", (ids) => twitch.moderation.getModeratorsAmong(ids), "user", "/moderation/moderators?broadcaster_id=1&user_id=2&user_id=3"],
  ["lookupUsers", (ids) => twitch.search.lookupUsers(ids), "app", "/users?id=2&id=3"],
  ["lookupGames", (ids) => twitch.search.lookupGames(ids), "app", "/games?id=2&id=3"],
];

test("getEditorIds asks for the whole list, and an answer without one is an error", async () => {
  answer.data = { data: [{ user_id: "2", user_name: "Two" }, { user_id: "3", user_name: "Three" }] };
  expect(await twitch.channels.getEditorIds()).toEqual(["2", "3"]);
  expect(axios.getUri(sent[0]!)).toBe("https://api.twitch.tv/helix/channels/editors?broadcaster_id=1");
  expect(sent[0]?.headers.get("Authorization")).toBe("Bearer user");
  answer.data = {};
  await expect(twitch.channels.getEditorIds()).rejects.toThrow("getEditorIds");
});

describe.each(reads)("%s", (name, read, token, query) => {
  test("asks for every id in one request, with the right token", async () => {
    answer.data = { data: [{ id: "row" }] };
    expect(await read(["2", "3"])).toEqual([{ id: "row" }] as unknown[]);
    expect(sent).toHaveLength(1);
    expect(axios.getUri(sent[0]!)).toBe(`https://api.twitch.tv/helix${query}`);
    expect(sent[0]?.headers.get("Authorization")).toBe(`Bearer ${token}`);
  });

  test("asks nothing without ids, and refuses more than 100 instead of leaving some out", async () => {
    expect(await read([])).toEqual([]);
    await expect(read(Array.from({ length: 101 }, (_, n) => String(n)))).rejects.toThrow(`${name} accepts at most 100 ids, got 101`);
    expect(sent).toHaveLength(0);
    await read(Array.from({ length: 100 }, (_, n) => String(n)));
    expect(sent).toHaveLength(1);
  });

  test.each([400, 403, 500, 503])("a %d throws: it isn't the answer that there is nobody", async (status) => {
    answer = { status, data: { status, message: "refused" } };
    await expect(read(["2"])).rejects.toMatchObject({ response: { status } });
  });

  test.each([["a page", "<html>Welcome</html>"], ["nothing", ""], ["null", null], ["no list", {}]])(
    "an answer that is %s throws too",
    async (_, data) => {
      answer.data = data;
      await expect(read(["2"])).rejects.toThrow(`${name}: Twitch gave no list`);
    },
  );
});

test("getClips takes several ids too, and sends its other filters as before", async () => {
  await twitch.clips.getClips({ id: ["a", "b"] });
  await twitch.clips.getClips({ broadcaster_id: "1", first: 5, is_featured: true });
  expect(sent.map((config) => axios.getUri(config))).toEqual([
    "https://api.twitch.tv/helix/clips?id=a&id=b",
    "https://api.twitch.tv/helix/clips?broadcaster_id=1&first=5&is_featured=true",
  ]);
});
