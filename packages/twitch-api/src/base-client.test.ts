import { describe, expect, mock, test } from "bun:test";
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import axios, { AxiosError } from "axios";

/* Token refresh failures, through a fake adapter so no request leaves the process. */

// Built from parts so Bun's source preview in an inspected stack can't contain them.
const CLIENT_SECRET = ["client", "secret", "must", "not", "leak"].join("-");
const REFRESH_TOKEN = ["refresh", "token", "must", "not", "leak"].join("-");
const USER_TOKEN = ["user", "token", "must", "not", "leak"].join("-");

process.env.TWITCH_CLIENT_ID = "test-client-id";
process.env.TWITCH_CLIENT_SECRET = CLIENT_SECRET;

/** False while a test wants the app client to fetch its first token. */
let appTokenStored = true;

mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => {
    if (!appTokenStored) throw new Error("no app token stored");
    return { access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() };
  },
  getChannelAccessToken: async () => USER_TOKEN,
  getStoredChannelTokens: async () => ({ accessToken: USER_TOKEN, refreshToken: REFRESH_TOKEN, refreshTokenCiphertext: "c" }),
  getNewerChannelAccessToken: async () => null,
  storeRefreshedChannelTokens: async (_client: unknown, _channel: string, _used: unknown, grant: { access_token: string }) =>
    grant.access_token,
  updateTwitchAppToken: async () => {},
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));
mock.module("./token-refresh-log", () => ({ logTokenRefreshFailure: async () => {} }));

const { TwitchApiBaseClient } = await import("./base-client");

class Probe extends TwitchApiBaseClient {
  user() {
    return this.clientApi().get("/videos", { params: { user_id: "123" } });
  }
  app() {
    return this.appApi().get("/streams");
  }
}

/** Helix answers 401, then the token endpoint refuses the refresh. */
const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const isRefresh = config.url?.startsWith("https://id.twitch.tv/");
  const status = isRefresh ? 400 : 401;
  const data = isRefresh
    ? { status: 400, message: "Invalid refresh token" }
    : { error: "Unauthorized", status: 401, message: "Invalid OAuth token" };
  const response = { status, statusText: "", headers: {}, config, data } as AxiosResponse;
  throw new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response);
};

describe("user token refresh failure", () => {
  test("logs what failed without the request's params or headers", async () => {
    axios.defaults.adapter = adapter;
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === "string" ? arg : Bun.inspect(arg))).join(" "));
    };
    try {
      const error = await new Probe("broadcaster-1").user().catch((e: unknown) => e);
      expect(axios.isAxiosError(error)).toBe(true);
    } finally {
      console.error = original;
    }

    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]).toBe(
      "[twitch-api] user token refresh failed: AxiosError: POST /oauth2/token -> 400 (Invalid refresh token)",
    );
    for (const line of lines) {
      expect(line).not.toContain(CLIENT_SECRET);
      expect(line).not.toContain(REFRESH_TOKEN);
      expect(line).not.toContain(USER_TOKEN);
    }
  });
});

describe("token requests", () => {
  /**
   * Keeps what was sent to the token endpoint and answers 200, except for the
   * first `helix401s` Helix calls, which answer 401 so the client refreshes.
   */
  function recordTokenRequests(helix401s: number) {
    const sent: InternalAxiosRequestConfig[] = [];
    let helixCalls = 0;
    const recording: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
      const isToken = config.url?.startsWith("https://id.twitch.tv/");
      if (isToken) sent.push(config);
      const status = !isToken && helixCalls++ < helix401s ? 401 : 200;
      const data = isToken ? { access_token: "new-token", refresh_token: "new-refresh", expires_in: 3600 } : {};
      const response = { status, statusText: "", headers: {}, config, data } as AxiosResponse;
      if (status === 200) return response;
      throw new AxiosError("Request failed with status code 401", AxiosError.ERR_BAD_REQUEST, config, {}, response);
    };
    axios.defaults.adapter = recording;
    return sent;
  }

  function expectFormBody(config: InternalAxiosRequestConfig, fields: Record<string, string>) {
    expect(config.method).toBe("post");
    expect(config.url).toBe("https://id.twitch.tv/oauth2/token");
    expect(config.params).toBeUndefined();
    expect(String(config.headers["Content-Type"])).toStartWith("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(String(config.data)))).toEqual({
      client_id: "test-client-id",
      client_secret: CLIENT_SECRET,
      ...fields,
    });
  }

  test("a user token refresh sends its fields as a form body", async () => {
    const sent = recordTokenRequests(1);
    await new Probe("broadcaster-2").user();

    expect(sent).toHaveLength(1);
    expectFormBody(sent[0]!, { grant_type: "refresh_token", refresh_token: REFRESH_TOKEN });
  });

  test("an app token request sends its fields as a form body", async () => {
    const sent = recordTokenRequests(0);
    appTokenStored = false;
    try {
      await new Probe().app();
    } finally {
      appTokenStored = true;
    }

    expect(sent).toHaveLength(1);
    expectFormBody(sent[0]!, { grant_type: "client_credentials" });
  });
});
