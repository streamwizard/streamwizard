import { afterEach, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { Hono } from "hono";

// The plugin-token routes through the real obs-nodes routes (auth, route
// order, response shapes). The database functions are replaced by a model
// of what they do; their SQL is tested in
// supabase/tests/database/cloud_plugin_tokens.test.sql.

const NODE_A_KEY = `plugin-token-test-node-a-${randomBytes(8).toString("hex")}`;
const NODE_B_KEY = `plugin-token-test-node-b-${randomBytes(8).toString("hex")}`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const nodeByKeyHash = new Map([
  [sha(NODE_A_KEY), "node-a"],
  [sha(NODE_B_KEY), "node-b"],
]);

const INSTANCE = "1a1a0000-0000-4000-8000-000000000221";

/** OBS instance id -> node id. */
let obsInstances: Map<string, string>;
/** OBS instance id -> its plugin row. */
let pluginRows: Map<string, { rowId: number; tokenHash: string; revoked: boolean; openSessions: number }>;
let nextRowId: number;
let failNext: boolean;
let reported: unknown[][];

const realSupabase = await import("@repo/supabase");
mock.module("@repo/supabase", () => ({ ...realSupabase, supabase: {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (...args: unknown[]) => reported.push(args) }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const realKeyQueries = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({
  ...realKeyQueries,
  lookupNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
}));
mock.module("@repo/supabase/queries/obs-plugin/cloud-plugin-tokens", () => ({
  issueCloudPluginToken: async (_c: unknown, obsInstanceId: string, nodeId: string, tokenHash: string) => {
    if (failNext) throw { code: "08006", message: "connection failure" };
    if (obsInstances.get(obsInstanceId) !== nodeId) return false;
    const row = pluginRows.get(obsInstanceId);
    if (row && !row.revoked) {
      // New token_hash on the live row: the trigger revokes its sessions.
      Object.assign(row, { tokenHash, openSessions: 0 });
    } else {
      // No row, or a revoked one: delete (sessions go with it) and insert.
      pluginRows.set(obsInstanceId, { rowId: nextRowId++, tokenHash, revoked: false, openSessions: 0 });
    }
    return true;
  },
  revokeCloudPluginToken: async (_c: unknown, obsInstanceId: string, nodeId: string) => {
    if (failNext) throw { code: "08006", message: "connection failure" };
    if (obsInstances.get(obsInstanceId) !== nodeId) return false;
    const row = pluginRows.get(obsInstanceId);
    if (row) Object.assign(row, { revoked: true, openSessions: 0 });
    return true;
  },
}));

let app: Hono;

beforeAll(async () => {
  const { obsNodeRoutes } = await import("@/modules/obs-nodes/routes");
  app = new Hono();
  app.route("/", obsNodeRoutes);
});

const call = (method: "POST" | "DELETE", id: string, key?: string) =>
  app.request(`/instances/${id}/plugin-token`, { method, headers: key ? { Authorization: `Bearer ${key}` } : {} });

/** A token a live row holds, as the plugin-session token check sees it. */
const tokenWorks = (token: string) => {
  const row = pluginRows.get(INSTANCE);
  return !!row && !row.revoked && row.tokenHash === sha(token);
};

let logSpies: ReturnType<typeof spyOn>[];

beforeEach(() => {
  obsInstances = new Map([[INSTANCE, "node-a"]]);
  pluginRows = new Map();
  nextRowId = 1;
  failNext = false;
  reported = [];
  logSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
});

afterEach(() => {
  for (const s of logSpies) s.mockRestore();
});

/** Everything written to the console during the test, as one string. */
const logged = () => logSpies.flatMap((s) => s.mock.calls.flat().map((a: unknown) => (typeof a === "string" ? a : JSON.stringify(a)))).join("\n");

describe("POST /instances/:id/plugin-token", () => {
  it("makes the cloud row and returns the token once, 201, no-store", async () => {
    const res = await call("POST", INSTANCE, NODE_A_KEY);

    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["token"]);
    expect(body.token).toMatch(/^swlp_[A-Za-z0-9_-]{43}$/);
    // Only the hash is stored.
    expect(pluginRows.get(INSTANCE)!.tokenHash).toBe(sha(body.token));
    expect(tokenWorks(body.token)).toBe(true);
  });

  it("replaces a live row's token: the old one is dead, its sessions revoked", async () => {
    const first = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;
    pluginRows.get(INSTANCE)!.openSessions = 1;

    const second = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;

    expect(second).not.toBe(first);
    expect(tokenWorks(first)).toBe(false);
    expect(tokenWorks(second)).toBe(true);
    expect(pluginRows.get(INSTANCE)).toMatchObject({ rowId: 1, openSessions: 0 });
  });

  it("after a revoke, a new token works (new row)", async () => {
    const first = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;
    expect((await call("DELETE", INSTANCE, NODE_A_KEY)).status).toBe(204);
    expect(tokenWorks(first)).toBe(false);

    const res = await call("POST", INSTANCE, NODE_A_KEY);

    expect(res.status).toBe(201);
    const second = (await res.json()).token;
    expect(tokenWorks(second)).toBe(true);
    expect(pluginRows.get(INSTANCE)!.rowId).toBe(2);
  });

  it("answers another node's instance, an unknown id and a malformed id with the same 404", async () => {
    const other = await call("POST", INSTANCE, NODE_B_KEY);
    const unknown = await call("POST", "1a1a0000-0000-4000-8000-0000000000ff", NODE_A_KEY);
    const malformed = await call("POST", "not-a-uuid", NODE_A_KEY);

    for (const res of [other, unknown, malformed]) expect(res.status).toBe(404);
    expect(await other.json()).toEqual({ error: "Instance not found" });
    expect(await unknown.json()).toEqual({ error: "Instance not found" });
    expect(pluginRows.size).toBe(0);
  });

  it("rejects a missing or unknown node key with 401", async () => {
    expect((await call("POST", INSTANCE)).status).toBe(401);
    expect((await call("POST", INSTANCE, "not-a-real-node-key")).status).toBe(401);
    expect(pluginRows.size).toBe(0);
  });

  it("a database error is a 500 without a token, reported without it", async () => {
    failNext = true;
    const res = await call("POST", INSTANCE, NODE_A_KEY);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not issue a plugin token" });
    expect(reported).toHaveLength(1);
    expect(JSON.stringify(reported)).not.toContain("swlp_");
  });

  it("never logs the token", async () => {
    const token = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;
    await call("POST", INSTANCE, NODE_B_KEY);
    await call("DELETE", INSTANCE, NODE_A_KEY);

    expect(logged()).not.toContain(token);
    expect(logged()).not.toContain("swlp_");
  });
});

describe("DELETE /instances/:id/plugin-token", () => {
  it("revokes the token: 204, empty body", async () => {
    const token = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;

    const res = await call("DELETE", INSTANCE, NODE_A_KEY);

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(tokenWorks(token)).toBe(false);
  });

  it("is idempotent: 204 without a row and for a revoked row", async () => {
    expect((await call("DELETE", INSTANCE, NODE_A_KEY)).status).toBe(204);
    await call("POST", INSTANCE, NODE_A_KEY);
    expect((await call("DELETE", INSTANCE, NODE_A_KEY)).status).toBe(204);
    expect((await call("DELETE", INSTANCE, NODE_A_KEY)).status).toBe(204);
  });

  it("404 for another node's instance or a malformed id, and the token keeps working", async () => {
    const token = (await (await call("POST", INSTANCE, NODE_A_KEY)).json()).token;

    expect((await call("DELETE", INSTANCE, NODE_B_KEY)).status).toBe(404);
    expect((await call("DELETE", "not-a-uuid", NODE_A_KEY)).status).toBe(404);
    expect(tokenWorks(token)).toBe(true);
  });

  it("rejects a missing node key with 401", async () => {
    expect((await call("DELETE", INSTANCE)).status).toBe(401);
  });

  it("a database error is a 500, not a 204", async () => {
    failNext = true;
    const res = await call("DELETE", INSTANCE, NODE_A_KEY);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not revoke the plugin token" });
  });
});
