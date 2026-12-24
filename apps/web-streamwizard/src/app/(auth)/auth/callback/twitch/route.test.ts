import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

const CHANNEL = "1001";
const USER = { id: "user-1", created_at: "2026-01-01T00:00:00Z" };

let channel: string | null;
let tokenOwner: string | null | Error;
let scopesError: Error | null;
/** The service-role writes to integrations_twitch. */
let saved: Record<string, unknown>[];

const session = { user: USER, provider_token: "access", provider_refresh_token: "refresh" };
const realServer = { ...(await import("@repo/supabase/next/server")) };
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: { exchangeCodeForSession: async () => ({ data: { session, user: USER }, error: null }) },
    from: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: scopesError }) }) }),
  }),
}));
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: {
    from: () => ({
      update: (row: Record<string, unknown>) => ({
        // Like the database: no channel row, nothing to save on.
        eq: () => {
          if (channel) saved.push(row);
          const result = { data: channel ? [{ user_id: USER.id }] : [], error: null };
          return Object.assign(Promise.resolve(result), { select: async () => result });
        },
      }),
    }),
  },
}));
const twitchApi = await import("@repo/twitch-api");
const crypto = await import("@repo/supabase/crypto");
const spies = [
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

async function signIn(): Promise<URL> {
  const response = await GET(new Request("https://streamwizard.test/auth/callback/twitch?code=code&next=/dashboard"));
  return new URL(response.headers.get("location") ?? "");
}

beforeEach(() => {
  channel = CHANNEL;
  tokenOwner = CHANNEL;
  scopesError = null;
  saved = [];
});

describe("Twitch callback", () => {
  it("saves the token of the account's own channel, and its scopes", async () => {
    expect((await signIn()).pathname).toBe("/dashboard");
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ access_token_ciphertext: "encrypted access", refresh_token_ciphertext: "encrypted refresh" });
    expect(saved[1]).toMatchObject({ twitch_scopes: ["clips:edit"] });
  });

  it("saves nothing for a token of another channel, and says so", async () => {
    tokenOwner = "2002";
    const to = await signIn();
    expect(to.pathname + to.search).toBe("/auth/auth-code-error?provider=twitch&reason=other_channel");
    expect(saved).toEqual([]);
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

  it("saves nothing for an account without a channel", async () => {
    channel = null;
    expect((await signIn()).searchParams.get("reason")).toBe("token_save_failed");
    expect(saved).toEqual([]);
  });
});
