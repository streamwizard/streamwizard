import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import axios, { type InternalAxiosRequestConfig } from "axios";

process.env.TWITCH_CLIENT_ID = "test-client-id";
process.env.TWITCH_CLIENT_SECRET = "test-client-secret";

let appTokenStored = true;
mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => {
    if (!appTokenStored) throw new Error("no app token stored");
    return { access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() };
  },
  getChannelAccessToken: async () => "user",
  getStoredChannelTokens: async () => ({ accessToken: "user", refreshToken: "refresh", refreshTokenCiphertext: "c" }),
  getNewerChannelAccessToken: async () => null,
  storeRefreshedChannelTokens: async () => "user",
  updateTwitchAppToken: async () => {},
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));

const { TwitchApiBaseClient } = await import("./base-client");
const { TwitchAuthClient, validateTwitchToken } = await import("./auth");

class Probe extends TwitchApiBaseClient {
  user() {
    return this.clientApi().get("/videos");
  }
  app() {
    return this.appApi().get("/streams");
  }
}

// A Twitch that takes a request and never answers it, on this computer. A
// request keeps its own limit, only shorter; one without a limit hangs.
const silent = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
const adapterBefore = axios.defaults.adapter;
const errorBefore = console.error;
beforeAll(() => {
  console.error = () => {};
  axios.defaults.adapter = (config: InternalAxiosRequestConfig) =>
    axios.getAdapter("http")({
      ...config,
      baseURL: undefined,
      url: `http://127.0.0.1:${silent.port}/`,
      timeout: config.timeout && 20,
    });
});
afterAll(() => {
  console.error = errorBefore;
  axios.defaults.adapter = adapterBefore;
  silent.stop(true);
});

const calls: [string, () => Promise<unknown>][] = [
  ["a call as the streamer", () => new Probe("1").user()],
  ["a call as the app", () => new Probe().app()],
  [
    "the app's first token",
    async () => {
      appTokenStored = false;
      await new Probe().app().finally(() => (appTokenStored = true));
    },
  ],
  ["checking a token in hand", () => validateTwitchToken("token")],
  ["checking the stored token", () => new TwitchAuthClient("1").validateUserToken()],
  ["withdrawing a token", () => new TwitchAuthClient("1").revokeUserToken()],
];

test.each(calls)("%s ends when Twitch doesn't answer", async (_, call) => {
  expect(String(await call().catch((error) => error))).toContain("timeout of 20ms exceeded");
});
