import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { AuthRetryableFetchError, AuthSessionMissingError, type SupabaseClient, type User } from "@supabase/supabase-js";

// resolveBroadcasterId decides which Twitch channel a signed-in user acts as,
// including for service-role work like the data export. It must only use the
// account's own integrations_twitch row, the same row the database's channel
// policies check: user_metadata is writable through supabase.auth.updateUser,
// and a Twitch identity on the account is not always its channel.

let rowLookups: string[];
let integrationTwitchId: string | null;
let integrationError: Error | null;
let signIn: { data: { user: User | null }; error: Error | null };
let reported: { error: unknown; tag: string }[];

// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchUserIdByUserId: async (_client: unknown, userId: string) => {
    rowLookups.push(userId);
    if (integrationError) throw integrationError;
    return integrationTwitchId;
  },
}));
const real = {
  server: { ...(await import("@repo/supabase/next/server")) },
  sentry: { ...(await import("@repo/sentry")) },
};
mock.module("@repo/supabase/next/server", () => ({
  ...real.server,
  createClient: async () => ({ auth: { getUser: async () => signIn } }),
}));
mock.module("@repo/sentry", () => ({
  ...real.sentry,
  reportError: (error: unknown, tag: string) => void reported.push({ error, tag }),
}));
afterAll(() => {
  mock.module("@repo/supabase/next/server", () => real.server);
  mock.module("@repo/sentry", () => real.sentry);
});

// Other test files mock "@/lib/auth" and bun shares module mocks across files,
// so load this file under its own specifier to get the real module.
const realAuthSpecifier = "./auth?real";
const { resolveBroadcasterId, getAuthContext, getAuthContextOrRedirect, getPageAuthContext, tryAuthContext, tryUser } =
  (await import(realAuthSpecifier)) as typeof import("./auth");

const client = {} as SupabaseClient;

function userWith(parts: { identities?: User["identities"]; user_metadata?: Record<string, unknown> }): User {
  return {
    id: "user-1",
    app_metadata: {},
    user_metadata: parts.user_metadata ?? {},
    aud: "authenticated",
    created_at: "2026-11-04T00:00:00Z",
    identities: parts.identities,
  } as User;
}

function twitchIdentity(identityData: Record<string, unknown>) {
  return {
    id: "identity-1",
    identity_id: "identity-1",
    user_id: "user-1",
    provider: "twitch",
    identity_data: identityData,
    created_at: "2026-11-04T00:00:00Z",
    last_sign_in_at: "2026-11-04T00:00:00Z",
    updated_at: "2026-11-04T00:00:00Z",
  };
}

beforeEach(() => {
  rowLookups = [];
  integrationTwitchId = null;
  integrationError = null;
  reported = [];
});

describe("resolveBroadcasterId", () => {
  test("uses the account's own Twitch integration row", async () => {
    integrationTwitchId = "1001";
    const user = userWith({ identities: [twitchIdentity({ provider_id: "1001", sub: "1001" })] });
    expect(await resolveBroadcasterId(client, user)).toBe("1001");
    expect(rowLookups).toEqual(["user-1"]);
  });

  test("a Twitch identity with another id is not the channel", async () => {
    integrationTwitchId = "1001";
    const user = userWith({ identities: [twitchIdentity({ provider_id: "3003", sub: "3003" })] });
    expect(await resolveBroadcasterId(client, user)).toBe("1001");
  });

  test("a Twitch identity without an integration row is not a channel", async () => {
    const user = userWith({ identities: [twitchIdentity({ provider_id: "1001", sub: "1001" })] });
    expect(await resolveBroadcasterId(client, user)).toBeNull();
    expect(rowLookups).toEqual(["user-1"]);
  });

  test("a forged user_metadata.sub is never used", async () => {
    integrationTwitchId = "2002";
    const user = userWith({
      identities: [twitchIdentity({ provider_id: "2002" })],
      user_metadata: { sub: "9999", provider_id: "9999" },
    });
    expect(await resolveBroadcasterId(client, user)).toBe("2002");

    integrationTwitchId = null;
    expect(await resolveBroadcasterId(client, userWith({ user_metadata: { sub: "9999" } }))).toBeNull();
  });

  test("an account without a Twitch identity uses its integration row too", async () => {
    integrationTwitchId = "2002";
    const discord = { ...twitchIdentity({ provider_id: "3003" }), provider: "discord" };
    expect(await resolveBroadcasterId(client, userWith({ identities: [discord] }))).toBe("2002");
    expect(await resolveBroadcasterId(client, userWith({ identities: [] }))).toBe("2002");
  });

  test("a failed read of the row throws instead of naming a channel", async () => {
    integrationError = new Error("db down");
    const user = userWith({ identities: [twitchIdentity({ provider_id: "1001" })] });
    await expect(resolveBroadcasterId(client, user)).rejects.toBe(integrationError);
  });
});

describe("tryAuthContext", () => {
  test("null without a report when signed out, or signed in without Twitch", async () => {
    signIn = { data: { user: null }, error: new AuthSessionMissingError() };
    expect(await tryAuthContext()).toBeNull();
    await expect(getAuthContext()).rejects.toThrow("Unauthenticated");

    signIn = { data: { user: userWith({}) }, error: null };
    expect(await tryAuthContext()).toBeNull();
    await expect(getAuthContext()).rejects.toThrow("No Twitch account linked");
    expect(reported).toEqual([]);
  });

  test("the context's channel is the integration row, whatever the Twitch identity says", async () => {
    const user = userWith({ identities: [twitchIdentity({ provider_id: "3003", sub: "3003" })] });
    signIn = { data: { user }, error: null };
    integrationTwitchId = "1001";
    expect((await getAuthContext()).broadcasterId).toBe("1001");

    integrationTwitchId = null;
    expect(await tryAuthContext()).toBeNull();
    await expect(getAuthContext()).rejects.toThrow("No Twitch account linked");
    expect(reported).toEqual([]);
  });

  test("reports a failed Twitch link lookup instead of taking it for no link", async () => {
    signIn = { data: { user: userWith({}) }, error: null };
    integrationError = new Error("db down");
    expect(await tryAuthContext()).toBeNull();
    expect(reported).toEqual([{ error: integrationError, tag: "auth.context" }]);
  });

  test("reports an auth outage instead of taking it for signed out", async () => {
    const outage = new AuthRetryableFetchError("fetch failed", 0);
    signIn = { data: { user: null }, error: outage };
    expect(await tryAuthContext()).toBeNull();
    expect(reported).toEqual([{ error: outage, tag: "auth.context" }]);
    await expect(getAuthContext()).rejects.toBe(outage);
  });
});

describe("tryUser", () => {
  test("gives the user of an account without a Twitch link too", async () => {
    const user = userWith({});
    signIn = { data: { user }, error: null };
    expect(await tryUser()).toBe(user);
    expect(rowLookups).toEqual([]);
  });

  test("null when signed out, and when Auth didn't answer, which is reported", async () => {
    signIn = { data: { user: null }, error: new AuthSessionMissingError() };
    expect(await tryUser()).toBeNull();
    expect(reported).toEqual([]);

    const outage = new AuthRetryableFetchError("no answer from auth", 0);
    signIn = { data: { user: null }, error: outage };
    expect(await tryUser()).toBeNull();
    expect(reported).toEqual([{ error: outage, tag: "auth.context" }]);
  });
});

describe("getPageAuthContext", () => {
  test("signed out, or without a Twitch link: the login page", async () => {
    const toLogin = { digest: expect.stringContaining("/login") };
    signIn = { data: { user: null }, error: new AuthSessionMissingError() };
    await expect(getPageAuthContext()).rejects.toMatchObject(toLogin);

    signIn = { data: { user: userWith({}) }, error: null };
    await expect(getPageAuthContext()).rejects.toMatchObject(toLogin);
  });

  test("a check that failed is an error, not a trip to the login page", async () => {
    const outage = new AuthRetryableFetchError("fetch failed", 0);
    signIn = { data: { user: null }, error: outage };
    await expect(getPageAuthContext()).rejects.toBe(outage);

    signIn = { data: { user: userWith({}) }, error: null };
    integrationError = new Error("db down");
    await expect(getPageAuthContext()).rejects.toBe(integrationError);
  });
});

describe("getAuthContextOrRedirect", () => {
  test("gives the context, and goes to the login page when signed out or without a Twitch link", async () => {
    const user = userWith({});
    signIn = { data: { user }, error: null };
    integrationTwitchId = "1001";
    expect(await getAuthContextOrRedirect()).toMatchObject({ user, broadcasterId: "1001" });

    const toLogin = { digest: expect.stringContaining(";/login;") };
    integrationTwitchId = null;
    await expect(getAuthContextOrRedirect()).rejects.toMatchObject(toLogin);
    signIn = { data: { user: null }, error: new AuthSessionMissingError() };
    await expect(getAuthContextOrRedirect()).rejects.toMatchObject(toLogin);
    expect(reported).toEqual([]);
  });

  test("goes to the error page when the check failed, and reports that", async () => {
    const toError = { digest: expect.stringContaining(";/error;") };
    const outage = new AuthRetryableFetchError("no answer for an action", 0);
    signIn = { data: { user: null }, error: outage };
    await expect(getAuthContextOrRedirect()).rejects.toMatchObject(toError);

    signIn = { data: { user: userWith({}) }, error: null };
    integrationError = new Error("no row for an action");
    await expect(getAuthContextOrRedirect()).rejects.toMatchObject(toError);
    expect(reported).toEqual([outage, integrationError].map((error) => ({ error, tag: "auth.context" })));
  });
});
