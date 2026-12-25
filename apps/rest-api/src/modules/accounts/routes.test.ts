import { beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { createAccountDeleter, type AccountDeleterDeps } from "@repo/supabase/queries/accounts/deletion";

// /api/account (SW-876) through Hono, with the real deletion steps on accounts
// in memory. Two accounts, so a deletion that reaches further than the caller shows.

const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const NEIGHBOUR = "0e0e0000-0000-4000-8000-0000000000b2";

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
const reported: string[] = [];
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_error: unknown, context: string) => void reported.push(context) }));
const { createAccountRoutes } = await import("./routes");

interface Account {
  twitch: string;
  files: string[];
}

let accounts: Map<string, Account>;
/** What the steps outside the database were asked, in order. */
let calls: string[];
let deps: AccountDeleterDeps;
let app: Hono;

/** A token here is the id of the account it was given to. */
const deleteAs = (token: string | null, init: RequestInit = {}, server: object = {}) =>
  app.request("/api/account", { method: "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : {}, ...init }, server);

beforeEach(() => {
  reported.length = 0;
  calls = [];
  accounts = new Map([
    [USER, { twitch: "111", files: [`assets/${USER}/a.png`] }],
    [NEIGHBOUR, { twitch: "222", files: [`assets/${NEIGHBOUR}/b.png`] }],
  ]);
  deps = {
    getAuthUser: async (id) => (accounts.has(id) ? { createdAt: "2026-01-01T00:00:00Z" } : null),
    countActiveObsInstances: async () => 0,
    getTwitchUserId: async (id) => accounts.get(id)?.twitch ?? null,
    getDiscordUserId: async () => null,
    listDiscordServers: async () => [],
    dropOwnServerRow: async () => false,
    listObsInstances: async () => [],
    deleteTicketFiles: async () => {},
    deleteUserData: async (id, reason) => void calls.push(`data ${id} ${reason}`),
    deleteAuthUser: async (id) => void accounts.delete(id),
    revokeTwitchToken: async (id) => void calls.push(`twitch ${id}`),
    deleteEventSubSubscriptions: async (id) => void calls.push(`eventsub ${id}`),
    leaveDiscord: async () => {},
    ownGuildId: undefined,
    leaveDiscordServer: async () => {},
    destroyObsInstances: async () => [],
    storage: {
      deleteObject: async () => {},
      deletePrefix: async (prefix) => {
        for (const account of accounts.values()) account.files = account.files.filter((file) => !file.startsWith(prefix));
      },
    },
    revokeSockets: async (id) => void calls.push(`sockets ${id}`),
    refreshWorkflowLibrary: async () => {},
    trackDeleted: () => {},
    report: () => {},
    wait: async () => {},
  };
  app = new Hono();
  // Stands in for supabaseMiddleware(): getUser() knows the accounts that exist.
  app.use("/api/*", async (c, next) => {
    const id = c.req.header("Authorization")?.replace("Bearer ", "");
    const user = id && accounts.has(id) ? { id } : null;
    c.set("supabase", {
      auth: { getUser: async () => ({ data: { user }, error: user ? null : { status: 401, code: "bad_jwt" } }) },
    } as never);
    await next();
  });
  // Looked up per call, so a test can change a step.
  app.route("/api/account", createAccountRoutes({ deleteAccount: (...args) => createAccountDeleter(deps)(...args) }));
});

describe("DELETE /api/account", () => {
  it("deletes the caller's account with every step, and leaves the neighbour's alone", async () => {
    const res = await deleteAs(USER);
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...accounts]).toEqual([[NEIGHBOUR, { twitch: "222", files: [`assets/${NEIGHBOUR}/b.png`] }]]);
    expect(calls).toEqual(["twitch 111", "eventsub 111", `data ${USER} requested`, `sockets ${USER}`]);
  });

  it("takes the account from the token, whatever else the request names", async () => {
    const body = JSON.stringify({ user_id: NEIGHBOUR, userId: NEIGHBOUR });
    const headers = { Authorization: `Bearer ${USER}`, "Content-Type": "application/json" };
    expect((await deleteAs(USER, { body, headers })).status).toBe(204);
    expect([...accounts.keys()]).toEqual([NEIGHBOUR]);
    expect((await app.request(`/api/account/${NEIGHBOUR}`, { method: "DELETE", headers })).status).toBe(404);
    expect([...accounts.keys()]).toEqual([NEIGHBOUR]);
  });

  it("needs a session", async () => {
    expect((await deleteAs(null)).status).toBe(401);
    expect((await deleteAs("someone-else")).status).toBe(401);
    expect(accounts.size).toBe(2);
    expect(calls).toEqual([]);
  });

  it("says that it failed, reports it, and can be asked again", async () => {
    const { deleteAuthUser } = deps;
    deps.deleteAuthUser = () => Promise.reject(new Error("auth down"));
    const res = await deleteAs(USER);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "failed" });
    expect(reported).toEqual(["accounts.delete: requested in the app"]);

    deps.deleteAuthUser = deleteAuthUser;
    expect((await deleteAs(USER)).status).toBe(204);
    expect([...accounts.keys()]).toEqual([NEIGHBOUR]);
  });

  it("runs one deletion for two requests at the same time", async () => {
    const answers = await Promise.all([deleteAs(USER), deleteAs(USER)]);
    expect(answers.map((res) => res.status)).toEqual([204, 204]);
    expect(calls.filter((call) => call.startsWith("data"))).toHaveLength(1);
  });

  it("stops after five tries, for this account only", async () => {
    const { deleteUserData } = deps;
    deps.deleteUserData = () => Promise.reject(new Error("db down"));
    for (let i = 0; i < 5; i++) expect((await deleteAs(USER)).status).toBe(500);
    deps.deleteUserData = deleteUserData;
    const res = await deleteAs(USER);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(accounts.has(USER)).toBe(true);
    expect((await deleteAs(NEIGHBOUR)).status).toBe(204);
  });

  it("asks the server to keep the connection open while the steps run", async () => {
    const timeouts: number[] = [];
    await deleteAs(USER, {}, { timeout: (_request: Request, seconds: number) => void timeouts.push(seconds) });
    expect(timeouts).toEqual([90]);
  });
});
