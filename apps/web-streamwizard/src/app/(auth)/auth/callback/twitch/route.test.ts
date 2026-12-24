import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

const CHANNEL = "1001";
const USER = { id: "user-1", created_at: "2026-01-01T00:00:00Z" };

let channel: string | null;
let tokenOwner: string | null | Error;
let scopesError: Error | null;
/** What Supabase Auth answers for the code. */
let exchange: { data: { session: Record<string, unknown> | null }; error: unknown };
/** The codes that were exchanged. */
let codes: string[];
/** The service-role writes to integrations_twitch, each with the column that names its row. */
let saved: Record<string, unknown>[];
/** How this browser was signed out. */
let signedOut: unknown[];

const session = { user: USER, provider_token: "access", provider_refresh_token: "refresh" };
const realServer = { ...(await import("@repo/supabase/next/server")) };
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async (code: string) => {
        codes.push(code);
        return exchange;
      },
      signOut: async (options: unknown) => (signedOut.push(options), { error: null }),
    },
    from: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: scopesError }) }) }),
  }),
}));
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: {
    from: () => ({
      update: (row: Record<string, unknown>) => ({
        // Like the database: no channel row, nothing to save on.
        eq: (column: string, value: unknown) => {
          if (channel) saved.push({ ...row, [column]: value });
          const result = { data: channel ? [{ user_id: USER.id }] : [], error: null };
          return Object.assign(Promise.resolve(result), { select: async () => result });
        },
      }),
    }),
  },
}));
const twitchApi = await import("@repo/twitch-api");
const crypto = await import("@repo/supabase/crypto");
const report = spyOn(await import("@repo/sentry"), "reportError").mockReturnValue(undefined);
const loginFailed = spyOn(await import("@/lib/tracking/track"), "trackLoginFailed").mockResolvedValue(undefined);
const spies = [
  report,
  loginFailed,
  spyOn(twitchApi, "validateTwitchToken").mockImplementation(async () => {
    if (tokenOwner instanceof Error) throw tokenOwner;
    return { client_id: "app", login: "name", user_id: tokenOwner, scopes: ["clips:edit"], expires_in: 1 };
  }),
  spyOn(crypto, "encryptToken").mockImplementation((plain) => ({ ciphertext: `encrypted ${plain}`, iv: "iv", authTag: "tag" })),
  spyOn(await import("@repo/supabase/queries/users/user"), "getTwitchUserIdByUserId").mockImplementation(async () => channel),
  spyOn(await import("@/server/twitch/eventsub/check-event-subscriptions"), "default").mockResolvedValue(undefined),
  spyOn(await import("@/lib/tracking/track"), "track").mockResolvedValue(undefined),
];
const { GET } = await import("./route");
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("@repo/supabase/next/server", () => realServer);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
});

/** Comes back from Twitch with this query, and gives where the visitor is sent. */
async function comeBack(query: Record<string, string>): Promise<URL> {
  const url = `https://streamwizard.test/auth/callback/twitch?${new URLSearchParams(query)}`;
  const response = await GET(new Request(url));
  return new URL(response.headers.get("location") ?? "");
}
const signIn = () => comeBack({ code: "code", next: "/dashboard" });

beforeEach(() => {
  channel = CHANNEL;
  tokenOwner = CHANNEL;
  scopesError = null;
  exchange = { data: { session }, error: null };
  codes = [];
  saved = [];
  signedOut = [];
  report.mockClear();
  loginFailed.mockClear();
});

describe("Twitch callback", () => {
  it("saves the token of the account's own channel, and its scopes", async () => {
    expect((await signIn()).pathname).toBe("/dashboard");
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ access_token_ciphertext: "encrypted access", refresh_token_ciphertext: "encrypted refresh" });
    expect(saved[1]).toMatchObject({ twitch_scopes: ["clips:edit"] });
    // On the row of the user the code belongs to.
    expect(saved.map((row) => row.user_id)).toEqual([USER.id, USER.id]);
    expect(codes).toEqual(["code"]);
    expect(signedOut).toEqual([]);
  });

  it("saves nothing when the code doesn't give a session", async () => {
    // An old code, and an account that is banned.
    for (const error of [{ status: 400, code: "bad_code_verifier" }, { status: 403, code: "user_banned" }]) {
      exchange = { data: { session: null }, error };
      expect((await signIn()).searchParams.get("reason")).toBe("exchange_failed");
      // The error counts, also with a session next to it.
      exchange = { data: { session }, error };
      expect((await signIn()).searchParams.get("reason")).toBe("exchange_failed");
    }
    exchange = { data: { session: null }, error: null };
    expect((await signIn()).searchParams.get("reason")).toBe("missing_tokens");
    expect(saved).toEqual([]);
  });

  it("saves nothing when Twitch's tokens didn't come along", async () => {
    for (const missing of ["provider_token", "provider_refresh_token"]) {
      exchange = { data: { session: { ...session, [missing]: null } }, error: null };
      expect((await signIn()).searchParams.get("reason")).toBe("missing_tokens");
    }
    expect(saved).toEqual([]);
  });

  it("goes to an error page when Twitch or Supabase Auth refused the sign-in", async () => {
    const refusals: Record<string, string>[] = [
      { error: "access_denied" },
      { error: "access_denied", error_code: "user_banned", error_description: "User is banned" },
      { error: "server_error" },
      {},
    ];
    for (const refusal of refusals) {
      expect((await comeBack({ ...refusal, next: "/dashboard" })).pathname).toBe("/auth/auth-code-error");
    }
    expect(codes).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("only sends the visitor on to an address on this site", async () => {
    const { host } = await signIn();
    for (const next of ["https://other.example/x", "//other.example", "/\\other.example", "/\t/other.example", "dashboard"]) {
      const signedIn = await comeBack({ code: "code", next });
      const declined = await comeBack({ error: "access_denied", scope_upgrade: "alerts", next });
      for (const to of [signedIn, declined]) expect([to.host, to.pathname]).toEqual([host, "/dashboard"]);
    }
    expect((await comeBack({ code: "code", next: "/dashboard/clips?page=2" })).pathname).toBe("/dashboard/clips");
  });

  it("goes back to where more rights were asked when the user says no", async () => {
    const to = await comeBack({ error: "access_denied", scope_upgrade: "alerts", next: "/dashboard/overlays" });
    expect(to.pathname + to.search).toBe("/dashboard/overlays?twitch_scope=declined");
    expect(saved).toEqual([]);
  });

  it("tells a banned account so, also when it asked for more rights", async () => {
    // What Supabase Auth 2.189 sends back for one.
    const refused = { error: "access_denied", error_code: "user_banned", error_description: "User is banned" };
    expect((await comeBack({ ...refused, next: "/dashboard" })).search).toBe("?provider=twitch&reason=account_banned");
    expect(loginFailed).toHaveBeenLastCalledWith("account_banned", undefined);
    expect((await comeBack({ ...refused, scope_upgrade: "alerts", next: "/dashboard" })).search).toBe("?provider=twitch&reason=account_banned");
    expect(loginFailed).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  it("saves nothing for more rights on another channel", async () => {
    tokenOwner = "2002";
    const to = await comeBack({ code: "code", scope_upgrade: "alerts", next: "/dashboard/overlays" });
    expect(to.searchParams.get("reason")).toBe("other_channel");
    expect(saved).toEqual([]);
  });

  it("saves nothing for a token of another channel, says so and signs this browser out", async () => {
    tokenOwner = "2002";
    const to = await signIn();
    expect(to.pathname + to.search).toBe("/auth/auth-code-error?provider=twitch&reason=other_channel");
    expect(saved).toEqual([]);
    expect(signedOut).toEqual([{ scope: "local" }]);
  });

  it("saves nothing when Twitch can't say whose token it is", async () => {
    for (const answer of [new Error("timeout"), null]) {
      tokenOwner = answer;
      const to = await signIn();
      expect(to.pathname).toBe("/auth/auth-code-error");
      expect(saved).toEqual([]);
    }
  });

  it("saves nothing when the permissions of the current token can't be read", async () => {
    scopesError = new Error("statement timeout");
    expect((await signIn()).searchParams.get("reason")).toBe("token_save_failed");
    expect(saved).toEqual([]);
  });

  it("saves nothing for an account without a channel, and signs this browser out", async () => {
    channel = null;
    for (const owner of [CHANNEL, new Error("timeout")]) {
      tokenOwner = owner;
      signedOut = [];
      expect((await signIn()).searchParams.get("reason")).toBe("no_channel");
      expect(saved).toEqual([]);
      expect(signedOut).toEqual([{ scope: "local" }]);
    }
  });

  it("passes on why the database refused a sign-in, without reporting it", async () => {
    for (const reason of ["second_twitch_account", "other_sign_in_method"]) {
      const to = await comeBack({ error: "server_error", error_description: reason, next: "/dashboard" });
      expect(to.pathname + to.search).toBe(`/auth/auth-code-error?provider=twitch&reason=${reason}`);
      expect(loginFailed).toHaveBeenLastCalledWith(reason, undefined);
    }
    expect(report).not.toHaveBeenCalled();
  });

  it("reports any other error of the sign-in", async () => {
    for (const [index, text] of ["Error creating identity", "second_twitch_account or so", ""].entries()) {
      const to = await comeBack({ error: "server_error", error_description: text, next: "/dashboard" });
      expect(to.searchParams.get("reason")).toBe("provider_error");
      expect(report).toHaveBeenCalledTimes(index + 1);
    }
    expect((await comeBack({ error: "access_denied", next: "/dashboard" })).searchParams.get("reason")).toBe("access_denied");
    expect(report).toHaveBeenCalledTimes(3);
  });
});
