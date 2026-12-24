import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash } from "crypto";
import { Hono } from "hono";

// The two routes with the node's key check, over a model of the database
// functions. Their SQL is tested in supabase/tests/database/cloud_plugin_tokens.test.sql.

const NODE_A_KEY = "plugin-token-test-node-a";
const NODE_B_KEY = "plugin-token-test-node-b";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const nodeByKeyHash = new Map([
  [sha256(NODE_A_KEY), "node-a"],
  [sha256(NODE_B_KEY), "node-b"],
]);

/** A Cloud OBS on node A. */
const INSTANCE = "1a1a0000-0000-4000-8000-000000000221";

/** The hash of the token that works now, by instance. */
let tokenHashes: Map<string, string>;
let databaseDown: boolean;
const onNode = (id: string, nodeId: string) => {
  if (databaseDown) throw new Error("connection refused");
  return id === INSTANCE && nodeId === "node-a";
};

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: undefined } }));
const realKeys = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({
  ...realKeys,
  lookupNodeByApiKeyHash: async (_c: unknown, keyHash: string) => nodeByKeyHash.get(keyHash) ?? null,
}));
const realTokens = await import("@repo/supabase/queries/obs-plugin/cloud-plugin-tokens");
mock.module("@repo/supabase/queries/obs-plugin/cloud-plugin-tokens", () => ({
  ...realTokens,
  issueCloudPluginToken: async (_c: unknown, id: string, nodeId: string, tokenHash: string) => {
    if (!onNode(id, nodeId)) return false;
    tokenHashes.set(id, tokenHash);
    return true;
  },
  revokeCloudPluginToken: async (_c: unknown, id: string, nodeId: string) => {
    if (!onNode(id, nodeId)) return false;
    tokenHashes.delete(id);
    return true;
  },
}));
const report = spyOn(await import("@repo/sentry"), "reportError");

const { obsNodeRoutes } = await import("@/modules/obs-nodes/routes");
const app = new Hono().route("/api/obs-nodes", obsNodeRoutes);

const call = async (method: "POST" | "DELETE", id = INSTANCE, key: string | null = NODE_A_KEY) =>
  app.request(`/api/obs-nodes/instances/${id}/plugin-token`, {
    method,
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  });
async function issue(): Promise<string> {
  const res = await call("POST");
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}
const works = (token: string) => tokenHashes.get(INSTANCE) === sha256(token);

/** Everything written to the console during a test. */
let logged: string[];
const spies: { mockRestore: () => void }[] = [];

beforeEach(() => {
  tokenHashes = new Map();
  databaseDown = false;
  logged = [];
  report.mockReset().mockImplementation(() => {});
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(spyOn(console, level).mockImplementation((...args) => void logged.push(Bun.inspect(args))));
  }
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  // Also in the tests about something else: no token anywhere but in the answer.
  expect(logged.join("\n") + Bun.inspect(report.mock.calls)).not.toContain("swlp_");
});

describe("POST /api/obs-nodes/instances/:id/plugin-token", () => {
  it("gives out a new token once, and stores only its hash", async () => {
    const res = await call("POST");
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    // apps/obs-instance-manager reads `token` (src/clients/streamwizard-api/plugin-token.ts).
    const body = (await res.json()) as { token: string };
    expect(body).toEqual({ token: expect.stringMatching(/^swlp_[A-Za-z0-9_-]{43}$/) });
    expect(works(body.token)).toBe(true);
  });

  it("every call replaces the token, also after a revoke", async () => {
    const first = await issue();
    const second = await issue();
    expect([works(first), works(second)]).toEqual([false, true]);
    expect((await call("DELETE")).status).toBe(204);
    expect(works(second)).toBe(false);
    expect(works(await issue())).toBe(true);
  });

  it("none on a key that was revoked in the last minute, and nothing it stored works", async () => {
    const key = "plugin-token-test-revoked-key";
    nodeByKeyHash.set(sha256(key), "node-a");
    expect((await call("POST", INSTANCE, key)).status).toBe(201);

    nodeByKeyHash.delete(sha256(key));
    const res = await call("POST", INSTANCE, key);
    expect(res.status).toBe(404); // not a 401: the key itself is still remembered
    expect(await res.json()).toEqual({ error: "Instance not found" });
    expect(tokenHashes.size).toBe(0);
    await issue();
  });

  it("a database error is a 500 without a token", async () => {
    databaseDown = true;
    const res = await call("POST");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not issue a plugin token" });
    expect(report.mock.calls.map((args) => args.slice(1))).toEqual([
      ["obs-nodes.issue-plugin-token", { instanceId: INSTANCE }],
    ]);
  });
});

describe("DELETE /api/obs-nodes/instances/:id/plugin-token", () => {
  it("stops the token: 204 with an empty body, also without a token and again", async () => {
    expect((await call("DELETE")).status).toBe(204);
    const token = await issue();
    const res = await call("DELETE");
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(works(token)).toBe(false);
    expect((await call("DELETE")).status).toBe(204);
  });

  it("a database error is a 500, not a 204", async () => {
    databaseDown = true;
    const res = await call("DELETE");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not revoke the plugin token" });
    expect(report.mock.calls.map((args) => args.slice(1))).toEqual([
      ["obs-nodes.revoke-plugin-token", { instanceId: INSTANCE }],
    ]);
  });
});

describe.each(["POST", "DELETE"] as const)("%s", (method) => {
  it("the same 404 for another node's instance, an unknown id and a malformed one", async () => {
    const token = await issue();
    for (const res of [
      await call(method, INSTANCE, NODE_B_KEY),
      await call(method, "1a1a0000-0000-4000-8000-0000000000ff"),
      await call(method, "not-a-uuid"),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Instance not found" });
    }
    expect(works(token)).toBe(true);
  });

  it("401 without a node's key", async () => {
    const token = await issue();
    expect((await call(method, INSTANCE, null)).status).toBe(401);
    expect((await call(method, INSTANCE, "not-a-node-key")).status).toBe(401);
    expect(works(token)).toBe(true);
  });
});
