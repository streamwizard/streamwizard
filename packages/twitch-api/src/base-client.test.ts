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

let hasRefreshToken = true;
/** The access token another process stores after ours was refused, a moment later: only a second read finds it. */
let renewed: string | null = null;
let newerReads = 0;
const loggedFailures: unknown[][] = [];
/** False while a test wants the app client to fetch its first token. */
let appTokenStored = true;

mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => {
    if (!appTokenStored) throw new Error("no app token stored");
    return { access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() };
  },
  getChannelAccessToken: async () => (newerReads > 1 && renewed) || USER_TOKEN,
  getStoredChannelTokens: async () => {
    if (!hasRefreshToken) throw new Error("No refresh token found for channel");
    return { accessToken: USER_TOKEN, refreshToken: REFRESH_TOKEN, refreshTokenCiphertext: "c" };
  },
  getNewerChannelAccessToken: async () => (++newerReads > 1 ? renewed : null),
  storeRefreshedChannelTokens: async (_client: unknown, _channel: string, _used: unknown, grant: { access_token: string }) =>
    grant.access_token,
  updateTwitchAppToken: async () => {},
}));
const refusedLogins: unknown[][] = [];
mock.module("@repo/supabase/queries/twitch/login-refused", () => ({
  markTwitchLoginRefused: async (_client: unknown, ...args: unknown[]) => void refusedLogins.push(args),
}));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));
mock.module("./token-refresh-log", () => ({ logTokenRefreshFailure: async (...args: unknown[]) => void loggedFailures.push(args) }));

const { TwitchApiBaseClient } = await import("./base-client");

class Probe extends TwitchApiBaseClient {
  user() {
    return this.clientApi().get("/videos", { params: { user_id: "123" } });
  }
  app() {
    return this.appApi().get("/streams");
  }
}

/** Helix answers 401, then the token endpoint answers the refresh with `refresh` (null: no answer at all). */
function answering(refresh: { status: number; message: string } | null): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    const answer = config.url?.startsWith("https://id.twitch.tv/") ? refresh : { status: 401, message: "Invalid OAuth token" };
    if (!answer) throw new AxiosError("connect ECONNREFUSED", "ECONNREFUSED", config, {});
    const response = { status: answer.status, statusText: "", headers: {}, config, data: answer } as AxiosResponse;
    throw new AxiosError(`Request failed with status code ${answer.status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response);
  };
}
const adapter = answering({ status: 400, message: "Invalid refresh token" });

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

  /** What a caller gets, as "path status" (or the error code when nothing answered). */
  async function rejection(refresh: Parameters<typeof answering>[0]): Promise<string> {
    axios.defaults.adapter = answering(refresh);
    const original = console.error;
    console.error = () => {};
    try {
      const error = (await new Probe("broadcaster-2").user().catch((e: unknown) => e)) as AxiosError;
      return `${error.config?.url} ${error.response?.status ?? error.code}`;
    } finally {
      console.error = original;
    }
  }

  test("a refresh refused for good rejects with the request's own 401", async () => {
    expect(await rejection({ status: 400, message: "Invalid refresh token" })).toBe("/videos 401");
    expect(await rejection({ status: 401, message: "invalid_grant" })).toBe("/videos 401");
    hasRefreshToken = false;
    try {
      expect(await rejection(null)).toBe("/videos 401");
    } finally {
      hasRefreshToken = true;
    }
  });

  test("a refresh that may work later rejects with its own error, so callers can retry", async () => {
    expect(await rejection({ status: 503, message: "Service unavailable" })).toBe("https://id.twitch.tv/oauth2/token 503");
    expect(await rejection(null)).toBe("https://id.twitch.tv/oauth2/token ECONNREFUSED");
  });
});

describe("telling the streamer to reconnect", () => {
  /** What is marked as refused after Twitch answers the refresh with `refresh`. */
  async function marked(refresh: Parameters<typeof answering>[0]) {
    refusedLogins.length = 0;
    axios.defaults.adapter = answering(refresh);
    await new Probe("broadcaster-5").user().catch(() => {});
    return refusedLogins;
  }

  test("a refused refresh token marks the login it was read from", async () => {
    expect(await marked({ status: 400, message: "Invalid refresh token" })).toEqual([["broadcaster-5", "c"]]);
    expect(await marked({ status: 401, message: "Invalid refresh token" })).toEqual([["broadcaster-5", "c"]]);
    hasRefreshToken = false;
    try {
      expect(await marked(null)).toEqual([["broadcaster-5", null]]);
    } finally {
      hasRefreshToken = true;
    }
  });

  test("an outage at Twitch, no answer, or a problem with our own app marks nothing", async () => {
    expect(await marked({ status: 503, message: "Service unavailable" })).toEqual([]);
    expect(await marked({ status: 500, message: "Could not check the refresh token" })).toEqual([]);
    expect(await marked({ status: 429, message: "Too many requests" })).toEqual([]);
    expect(await marked(null)).toEqual([]);
    expect(await marked({ status: 400, message: "invalid client" })).toEqual([]);
  });
});

test("a login another service just renewed is used, not called dead", async () => {
  renewed = "access-2";
  newerReads = 0;
  loggedFailures.length = 0;
  axios.defaults.adapter = async (config) => {
    const refresh = config.url?.startsWith("https://id.twitch.tv/");
    const works = !refresh && String(config.headers.Authorization).endsWith("access-2");
    const response = { status: works ? 200 : refresh ? 400 : 401, statusText: "", headers: {}, config, data: { message: "Invalid refresh token" } } as AxiosResponse;
    if (works) return response;
    throw new AxiosError("refused", AxiosError.ERR_BAD_REQUEST, config, {}, response);
  };
  try {
    expect((await new Probe("broadcaster-4").user()).status).toBe(200);
    expect(loggedFailures).toEqual([]);
  } finally {
    renewed = null;
  }
});

test("every Twitch call has a time limit, so one that hangs can't hold its caller", async () => {
  const limits: unknown[] = [];
  axios.defaults.adapter = async (config) => (limits.push(config.timeout), { status: 200, statusText: "", headers: {}, config, data: {} });
  await new Probe("broadcaster-3").user();
  await new Probe("broadcaster-3").app();
  expect(limits).toEqual([15_000, 15_000]);
});

describe("a 401 on the app token", () => {
  /** Requests made to Twitch's token endpoints when Helix answers 401 and `validate` says whether the token works. */
  async function tokenCalls(tokenWorks: boolean): Promise<{ calls: string[]; status: unknown }> {
    const calls: string[] = [];
    axios.defaults.adapter = async (config) => {
      const url = config.url ?? "";
      const status = url.endsWith("/validate") ? (tokenWorks ? 200 : 401) : url.endsWith("/token") ? 200 : 401;
      if (url.startsWith("https://id.twitch.tv/")) calls.push(url.replace("https://id.twitch.tv/oauth2/", ""));
      const response = { status, statusText: "", headers: {}, config, data: { access_token: "new", expires_in: 3600 } } as AxiosResponse;
      if (status === 200) return response;
      throw new AxiosError("Request failed with status code 401", AxiosError.ERR_BAD_REQUEST, config, {}, response);
    };
    const error = (await new Probe(null).app().catch((e: unknown) => e)) as AxiosError;
    return { calls, status: error.response?.status };
  }

  test("makes no new token when the token itself still works", async () => {
    expect(await tokenCalls(true)).toEqual({ calls: ["validate"], status: 401 });
  });

  test("refreshes a token that stopped working", async () => {
    expect(await tokenCalls(false)).toEqual({ calls: ["validate", "token", "validate", "token"], status: 401 });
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
