import { beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";

// GET and DELETE /api/account, and the EventSub revoke handler that shares the
// deletion core, with Supabase, Twitch, Discord, R2, ws-server and PostHog
// mocked. Every call lands in `calls` so the order can be checked.

const USER_ID = "0e0e0000-0000-4000-8000-000000000001";
const BROADCASTER = "1001";

let calls: string[];
let reported: string[];
let tracked: { userId: string; event: string; props: unknown; options: unknown }[];
let tokenRow: { data: { access_token_ciphertext: string | null } | null; error: { code: string } | null };
let integrationBroadcaster: string | null;
let dataError: Error | null;
let authError: { message: string; status?: number; code?: string } | null;
let discordEnv: { botToken: string; guildId: string } | null;
let revokeData: string | null;

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
const DIAGNOSTICS_REF = "SWD-AAAA-BBBB";
mock.module("@repo/supabase", () => ({
  supabase: {
    // The live-diagnostics bucket: one bundle with one file.
    storage: {
      from: () => ({
        list: async (prefix: string) => ({
          data: prefix === USER_ID ? [{ name: DIAGNOSTICS_REF }] : prefix === `${USER_ID}/${DIAGNOSTICS_REF}` ? [{ name: "info.txt.gz" }] : [],
          error: null,
        }),
        remove: async (paths: string[]) => {
          calls.push(`removeDiagnostics:${paths.join(",")}`);
          return { data: [], error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          calls.push(`deleteUser:${id}`);
          return { error: authError };
        },
      },
    },
  },
}));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchIntegrationWithTokenByUserId: async () => tokenRow,
  getTwitchUserIdByUserIdMaybe: async () => integrationBroadcaster,
  getTwitchIntegrationByBroadcasterId: async () => ({ data: { user_id: USER_ID }, error: null }),
  getDiscordIntegrationByUserId: async () => ({ data: { discord_user_id: "d-1" }, error: null }),
  deleteAccountData: async (_c: unknown, id: string) => {
    calls.push(`deleteAccountData:${id}`);
    return { data: id, error: dataError };
  },
  deleteUserData: async (_c: unknown, twitchId: string) => {
    calls.push(`deleteUserData:${twitchId}`);
    return { data: revokeData, error: null };
  },
}));
const realDiscordQueries = await import("@repo/supabase/queries/discord/discord");
mock.module("@repo/supabase/queries/discord/discord", () => ({
  ...realDiscordQueries,
  getGuildSettings: async () => ({ verified_role_id: "role-1" }),
  getDiscordUserIdForUser: async () => "d-1",
}));
const realTickets = await import("@repo/supabase/queries/tickets/tickets");
mock.module("@repo/supabase/queries/tickets/tickets", () => ({
  ...realTickets,
  getTicketAttachmentKeysByAuthor: async () => {
    calls.push("collectKeys");
    return ["tickets/a.png"];
  },
}));
mock.module("@/lib/r2", () => ({
  r2: {
    deleteObject: async (key: string) => {
      calls.push(`deleteObject:${key}`);
    },
    deletePrefix: async (prefix: string) => {
      calls.push(`deletePrefix:${prefix}`);
    },
  },
}));
const realWsServer = await import("@/lib/ws-server");
mock.module("@/lib/ws-server", () => ({
  ...realWsServer,
  revokeAllUserSockets: async (id: string) => {
    calls.push(`revokeSockets:${id}`);
  },
}));
const realTarget = await import("@/modules/discord-live/target");
mock.module("@/modules/discord-live/target", () => ({ ...realTarget, liveEnv: () => discordEnv }));
const realDiscordApi = await import("@repo/discord-api");
mock.module("@repo/discord-api", () => ({
  ...realDiscordApi,
  DiscordApi: class {
    members = {
      removeRole: async (discordUserId: string, roleId: string) => {
        calls.push(`removeRole:${discordUserId}:${roleId}`);
      },
    };
  },
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    constructor(private channel?: string) {}
    auth = {
      revokeUserToken: async () => {
        calls.push(`revokeToken:${this.channel}`);
        throw new Error("token already expired");
      },
    };
    eventsub = {
      getSubscriptions: async (channel: string) => ({ data: [{ id: `sub-${channel}` }] }),
      deleteSubscription: async (id: string) => {
        calls.push(`deleteSub:${id}`);
      },
    };
  },
}));
const realPosthog = await import("@repo/posthog/server");
mock.module("@repo/posthog/server", () => ({
  ...realPosthog,
  trackServer: (userId: string, event: string, props: unknown, options: unknown) => {
    tracked.push({ userId, event, props, options });
  },
}));

type TestUser = { id: string; email?: string; created_at?: string; identities?: unknown[]; user_metadata?: unknown } | null;
let signedIn: TestUser;
let app: Hono;
let handleUserAuthorizationRevoke: typeof import("@/modules/eventsub/handlers/user-authorization-revoke").handleUserAuthorizationRevoke;

beforeAll(async () => {
  const { accountRoutes } = await import("./routes");
  ({ handleUserAuthorizationRevoke } = await import("@/modules/eventsub/handlers/user-authorization-revoke"));
  app = new Hono();
  // Stands in for supabaseMiddleware(): getUser() returns `signedIn`.
  app.use("/api/account/*", async (c, next) => {
    c.set("supabase", {
      auth: {
        getUser: async () =>
          signedIn ? { data: { user: signedIn }, error: null } : { data: { user: null }, error: { status: 401, code: "bad_jwt" } },
      },
    } as never);
    await next();
  });
  app.route("/api/account", accountRoutes);
});

beforeEach(() => {
  calls = [];
  reported = [];
  tracked = [];
  tokenRow = { data: { access_token_ciphertext: "cipher" }, error: null };
  integrationBroadcaster = null;
  dataError = null;
  authError = null;
  discordEnv = { botToken: "bot", guildId: "guild" };
  revokeData = USER_ID;
  signedIn = {
    id: USER_ID,
    email: "someone@example.com",
    created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    identities: [{ provider: "twitch", identity_data: { provider_id: BROADCASTER } }],
  };
});

const get = () => app.request("/api/account");
const del = () => app.request("/api/account", { method: "DELETE", headers: { "User-Agent": "SWL-test" } });
/** Lets the fire-and-forget R2 purge finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The R2 and Supabase storage calls a full purge makes. */
const R2_CALLS = [
  "deleteObject:tickets/a.png",
  `deletePrefix:assets/${USER_ID}/`,
  `removeDiagnostics:${USER_ID}/${DIAGNOSTICS_REF}/info.txt.gz`,
];

describe("GET /api/account", () => {
  it("is true when a Twitch token is stored, without the token", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ web_setup: true });
    expect(text).not.toContain("cipher");
  });

  it("is false when the token is null", async () => {
    tokenRow = { data: { access_token_ciphertext: null }, error: null };
    expect(await (await get()).json()).toEqual({ web_setup: false });
  });

  it("is false when there is no Twitch row", async () => {
    tokenRow = { data: null, error: { code: "PGRST116" } };
    expect(await (await get()).json()).toEqual({ web_setup: false });
  });

  it("is 500 on another database error", async () => {
    tokenRow = { data: null, error: { code: "08006" } };
    expect((await get()).status).toBe(500);
    expect(reported).toEqual(["account: web setup"]);
  });

  it("is 401 without a user", async () => {
    signedIn = null;
    expect((await get()).status).toBe(401);
  });
});

describe("DELETE /api/account", () => {
  it("runs the Twitch and Discord steps, deletes the data, then the files and the user", async () => {
    const res = await del();
    expect(res.status).toBe(204);
    await settle();
    expect(calls.slice(0, 5)).toEqual([
      `revokeToken:${BROADCASTER}`,
      `deleteSub:sub-${BROADCASTER}`,
      "removeRole:d-1:role-1",
      "collectKeys",
      `deleteAccountData:${USER_ID}`,
    ]);
    // The R2 purge runs after the data delete and is not awaited, so it may
    // interleave with the auth user delete.
    expect(calls.slice(5).sort()).toEqual([...R2_CALLS, `deleteUser:${USER_ID}`, `revokeSockets:${USER_ID}`].sort());
    // The failed token revoke is reported, not fatal.
    expect(reported).toEqual(["account.delete: twitch token"]);
    expect(tracked).toHaveLength(1);
    expect(tracked[0]).toMatchObject({ userId: USER_ID, event: "account_deleted", props: { account_age_days: 3 } });
    const options = tracked[0]!.options as { internal: boolean; request: Request };
    expect(options.internal).toBe(false);
    expect(options.request.headers.get("user-agent")).toBe("SWL-test");
  });

  it("skips only the token revoke when no Twitch token is stored", async () => {
    tokenRow = { data: { access_token_ciphertext: null }, error: null };
    expect((await del()).status).toBe(204);
    expect(calls).not.toContain(`revokeToken:${BROADCASTER}`);
    expect(calls).toContain(`deleteSub:sub-${BROADCASTER}`);
    expect(reported).toEqual([]);
  });

  it("is 500 when the data delete fails, and keeps the files and the auth user", async () => {
    dataError = new Error("rpc failed");
    const res = await del();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Couldn't delete your account");
    await settle();
    expect(calls).not.toContain(`deleteUser:${USER_ID}`);
    for (const call of R2_CALLS) expect(calls).not.toContain(call);
    expect(tracked).toEqual([]);
  });

  it("is 500 when deleting the auth user fails", async () => {
    authError = { message: "gotrue down", status: 500 };
    expect((await del()).status).toBe(500);
    expect(tracked).toEqual([]);
  });

  it("is 204 without a second event when a concurrent delete already removed the user", async () => {
    authError = { message: "User not found", status: 404, code: "user_not_found" };
    expect((await del()).status).toBe(204);
    expect(tracked).toEqual([]);
  });

  it("is 401 without a user and deletes nothing", async () => {
    signedIn = null;
    expect((await del()).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("ignores user_metadata for the broadcaster id", async () => {
    signedIn = { id: USER_ID, identities: [], user_metadata: { sub: "9999", provider_id: "9999" } };
    integrationBroadcaster = "2002";
    await del();
    expect(calls).toContain("revokeToken:2002");
    expect(calls.join()).not.toContain("9999");
  });

  it("skips the Twitch steps without a broadcaster id and skips Discord without env, but still deletes", async () => {
    signedIn = { id: USER_ID, identities: [] };
    discordEnv = null;
    expect((await del()).status).toBe(204);
    await settle();
    expect(calls.slice(0, 2)).toEqual(["collectKeys", `deleteAccountData:${USER_ID}`]);
    expect(calls.slice(2).sort()).toEqual([...R2_CALLS, `deleteUser:${USER_ID}`, `revokeSockets:${USER_ID}`].sort());
  });
});

describe("user.authorization.revoke handler", () => {
  const event = { user_id: BROADCASTER } as never;

  it("revokes the Discord role, deletes the data by Twitch id, then the files and the auth user, without Twitch calls", async () => {
    await handleUserAuthorizationRevoke(event);
    await settle();
    expect(calls.slice(0, 3)).toEqual(["removeRole:d-1:role-1", "collectKeys", `deleteUserData:${BROADCASTER}`]);
    expect(calls.slice(3).sort()).toEqual([...R2_CALLS, `deleteUser:${USER_ID}`, `revokeSockets:${USER_ID}`].sort());
  });

  it("stops when the user is already gone, keeping the files", async () => {
    revokeData = null;
    await handleUserAuthorizationRevoke(event);
    await settle();
    expect(calls).not.toContain(`deleteUser:${USER_ID}`);
    for (const call of R2_CALLS) expect(calls).not.toContain(call);
  });

  it("throws when deleting the auth user fails", async () => {
    authError = { message: "gotrue down", status: 500 };
    await expect(handleUserAuthorizationRevoke(event)).rejects.toThrow("gotrue down");
  });
});
