import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AxiosResponse } from "axios";
import axios, { AxiosError } from "axios";

/* Whether a login is gone for good, through a fake adapter so no request leaves the process. */

process.env.TWITCH_CLIENT_ID = "test-client-id";
process.env.TWITCH_CLIENT_SECRET = "test-client-secret";

/** The access token in the database. */
let stored = "user-token";

const realTokens = await import("@repo/supabase/queries/twitch/tokens");
mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  ...realTokens,
  getChannelAccessToken: async () => stored,
  getStoredChannelTokens: async () => ({ accessToken: stored, refreshToken: "refresh-token", refreshTokenCiphertext: "c" }),
  getNewerChannelAccessToken: async () => null,
  storeRefreshedChannelTokens: async (_client: unknown, _channel: string, _used: unknown, grant: { access_token: string }) =>
    (stored = grant.access_token),
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));
mock.module("./token-refresh-log", () => ({ logTokenRefreshFailure: async () => {} }));

const { TwitchAuthClient } = await import("./auth");

const realAdapter = axios.defaults.adapter;
const errors = spyOn(console, "error");

/** Twitch's answer to the validate call per token, and to the refresh. No status: it can't be reached. */
function twitchAnswers(validate: Record<string, number>, refresh?: number) {
  errors.mockImplementation(() => {});
  axios.defaults.adapter = async (config) => {
    const isRefresh = config.url!.endsWith("/token");
    const token = String(config.headers.Authorization).replace(/^\w+ /, "");
    const status = isRefresh ? refresh : validate[token];
    if (!status) throw new AxiosError("connect ECONNREFUSED", "ECONNREFUSED", config, {});
    const data = isRefresh ? { access_token: "new-token" } : { user_id: "1", scopes: [] };
    const response: AxiosResponse = { status, statusText: "", headers: {}, config, data };
    if (status === 200) return response;
    throw new AxiosError("refused", AxiosError.ERR_BAD_REQUEST, config, {}, response);
  };
}

afterEach(() => {
  axios.defaults.adapter = realAdapter;
  stored = "user-token";
  errors.mockRestore();
});

describe("isUserAccessGone", () => {
  const isGone = () => new TwitchAuthClient("1").isUserAccessGone();

  test("no, when the stored token still works", async () => {
    twitchAnswers({ "user-token": 200 });
    expect(await isGone()).toBe(false);
  });

  test("no, when only the access token ran out", async () => {
    twitchAnswers({ "user-token": 401, "new-token": 200 }, 200);
    expect(await isGone()).toBe(false);
  });

  test("yes, when Twitch refuses the refresh too", async () => {
    twitchAnswers({ "user-token": 401 }, 400);
    expect(await isGone()).toBe(true);
  });

  test("no answer isn't a yes", async () => {
    twitchAnswers({});
    await expect(isGone()).rejects.toThrow("ECONNREFUSED");
    twitchAnswers({ "user-token": 503 });
    await expect(isGone()).rejects.toThrow("refused");
    twitchAnswers({ "user-token": 401 }, 503);
    await expect(isGone()).rejects.toThrow("refused");
  });
});
