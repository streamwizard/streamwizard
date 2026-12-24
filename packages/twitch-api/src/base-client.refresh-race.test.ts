import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import axios, { AxiosError } from "axios";

/*
 * Two processes refreshing one channel's token at the same time, seen from the
 * one that comes second. The stored row is a stand-in here; which write wins
 * is tested with the queries (packages/supabase, queries/twitch/tokens.test.ts).
 */

process.env.TWITCH_CLIENT_ID ??= "test-client-id";
process.env.TWITCH_CLIENT_SECRET ??= "test-client-secret";

interface Row {
  accessToken: string;
  refreshToken: string;
}
const EXPIRED: Row = { accessToken: "expired-token", refreshToken: "refresh-0" };
const WINNER: Row = { accessToken: "winner-token", refreshToken: "refresh-winner" };

/** The channel's stored tokens: a stand-in for the row, with the queries' behaviour. */
let row: Row;
/** Whether another process stores its grant while this one is waiting for Twitch. */
let otherProcessStoresFirst: boolean;
let failureLogs: number;

const stored = () => ({ ...row, refreshTokenCiphertext: `ciphertext of ${row.refreshToken}` });
const holds = (used: Row) => row.accessToken === used.accessToken && row.refreshToken === used.refreshToken;

mock.module("@repo/supabase/queries/twitch/tokens", () => ({
  getTwitchAppToken: async () => ({ access_token: "app", expires_in: 3600, updated_at: new Date().toISOString() }),
  getChannelAccessToken: async () => row.accessToken,
  getStoredChannelTokens: async () => stored(),
  getNewerChannelAccessToken: async (_client: unknown, _channel: string, used: Row) => (holds(used) ? null : row.accessToken),
  storeRefreshedChannelTokens: async (
    _client: unknown,
    _channel: string,
    used: Row,
    grant: { access_token: string; refresh_token: string },
  ) => {
    if (holds(used)) row = { accessToken: grant.access_token, refreshToken: grant.refresh_token };
    return row.accessToken;
  },
  updateTwitchAppToken: async () => {},
}));
mock.module("@repo/supabase/queries/twitch/login-refused", () => ({ markTwitchLoginRefused: async () => {} }));
mock.module("@repo/metrics", () => ({ trackTwitchApiRequest: () => {}, normalizeEndpoint: (url: string) => url }));
mock.module("./token-refresh-log", () => ({
  logTokenRefreshFailure: async () => {
    failureLogs++;
  },
}));

const { TwitchApiBaseClient } = await import("./base-client");

class Probe extends TwitchApiBaseClient {
  videos() {
    return this.clientApi().get<{ ok: boolean }>("/videos", { params: { user_id: "123" } });
  }
}

/** The bearer tokens Helix saw, in order. */
let helixBearers: string[];

/**
 * Helix refuses the expired token and accepts any other. The token endpoint
 * answers with `refresh`: a new grant, or a refusal of the refresh token.
 */
function adapterWith(refresh: "grants" | "refuses"): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    const respond = (status: number, data: unknown) => {
      const response = { status, statusText: "", headers: {}, config, data } as AxiosResponse;
      if (status < 400) return response;
      throw new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response);
    };
    if (config.url?.startsWith("https://id.twitch.tv/")) {
      if (otherProcessStoresFirst) row = { ...WINNER };
      return refresh === "grants"
        ? respond(200, { access_token: "own-token", refresh_token: "refresh-own", expires_in: 3600 })
        : respond(400, { status: 400, message: "Invalid refresh token" });
    }
    const bearer = String(config.headers.Authorization).replace("Bearer ", "");
    helixBearers.push(bearer);
    return bearer === EXPIRED.accessToken
      ? respond(401, { status: 401, message: "Invalid OAuth token" })
      : respond(200, { ok: true });
  };
}

/** Runs `run` and returns what it logged with console.error. */
async function errorLines(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines;
}

beforeEach(() => {
  row = { ...EXPIRED };
  otherProcessStoresFirst = false;
  failureLogs = 0;
  helixBearers = [];
});

describe("a token refresh next to another process's", () => {
  test("alone, it stores its own grant and retries with it", async () => {
    axios.defaults.adapter = adapterWith("grants");
    const response = await new Probe("race-1").videos();

    expect(response.data).toEqual({ ok: true });
    expect(row).toEqual({ accessToken: "own-token", refreshToken: "refresh-own" });
    expect(helixBearers).toEqual(["expired-token", "own-token"]);
  });

  test("when its grant comes second, the stored tokens stay and the request goes on with them", async () => {
    axios.defaults.adapter = adapterWith("grants");
    otherProcessStoresFirst = true;
    const response = await new Probe("race-2").videos();

    expect(response.data).toEqual({ ok: true });
    expect(row).toEqual(WINNER);
    expect(helixBearers).toEqual(["expired-token", "winner-token"]);
    expect(failureLogs).toBe(0);
  });

  test("when Twitch refuses a refresh token another process just used, the request goes on with the stored token", async () => {
    axios.defaults.adapter = adapterWith("refuses");
    otherProcessStoresFirst = true;
    let response: AxiosResponse | undefined;
    const lines = await errorLines(async () => {
      response = await new Probe("race-3").videos();
    });

    expect(response?.data).toEqual({ ok: true });
    expect(row).toEqual(WINNER);
    expect(helixBearers).toEqual(["expired-token", "winner-token"]);
    // Not a dead token: nothing is logged or sent to the log channel.
    expect(lines).toEqual([]);
    expect(failureLogs).toBe(0);
  });

  test("a refused refresh token with nothing newer stored still fails and is logged", async () => {
    axios.defaults.adapter = adapterWith("refuses");
    let error: unknown;
    const lines = await errorLines(async () => {
      error = await new Probe("race-4").videos().catch((e: unknown) => e);
    });

    // The request's own 401: a login that is gone, not a refusal of what was asked.
    expect(axios.isAxiosError(error) && error.response?.status).toBe(401);
    expect(row).toEqual(EXPIRED);
    expect(helixBearers).toEqual(["expired-token"]);
    expect(lines[0]).toBe(
      "[twitch-api] user token refresh failed: AxiosError: POST /oauth2/token -> 400 (Invalid refresh token)",
    );
    expect(failureLogs).toBe(1);
  });
});
