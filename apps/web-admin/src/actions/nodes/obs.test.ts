import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

const NODE_A = "aaaaaaaa-0000-4000-8000-000000000001";
const NODE_B = "bbbbbbbb-0000-4000-8000-000000000002";
const INSTANCE = "cccccccc-0000-4000-8000-000000000003";
const OWNER = "eeeeeeee-0000-4000-8000-000000000005";

const nodes: Record<string, { id: string; api_url: string | null }> = {
  [NODE_A]: { id: NODE_A, api_url: "https://a.node.test" },
  [NODE_B]: { id: NODE_B, api_url: "https://b.node.test" },
};
let lookups: string[] = [];

// Spread the real exports: bun shares module mocks across test files.
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => "admin-user" }));
mock.module("@/lib/env", () => ({ env: {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const realInstanceDetails = await import("@repo/supabase/queries/obs-nodes/instance-details");
mock.module("@repo/supabase/queries/obs-nodes/instance-details", () => ({
  ...realInstanceDetails,
  getInstanceByIdWithOwner: async (_c: unknown, id: string) => {
    lookups.push(id);
    return id === INSTANCE ? { id, node_id: NODE_B, user_id: OWNER } : null;
  },
  getInstanceObsWsPasswordFields: async () => ({ owner: OWNER, ciphertext: "c", iv: "i", tag: "t" }),
}));
const realNodeQueries = await import("@repo/supabase/queries/obs-nodes/nodes");
mock.module("@repo/supabase/queries/obs-nodes/nodes", () => ({
  ...realNodeQueries,
  getNodeById: async (_c: unknown, id: string) => {
    lookups.push(id);
    return nodes[id] ?? null;
  },
}));

const signToken = spyOn(await import("@repo/node-token"), "signNodeToken").mockImplementation(async () => "node-token");
const decrypt = spyOn(await import("@repo/supabase/crypto"), "decryptToken").mockImplementation(() => "hunter2");
const report = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const { rows: logRows, insert } = await keepAdminLog();
afterAll(() => {
  for (const spy of [signToken, decrypt, report]) spy.mockRestore();
});

const {
  createInstanceAction,
  deleteNodeAction,
  getInstanceNodeApiUrlAction,
  getInstanceObsWsPasswordAdminAction,
  mintAdminNodeTokenAction,
  removeInstanceAdminAction,
} = await import("./obs");

describe("getInstanceNodeApiUrlAction", () => {
  beforeEach(() => {
    lookups = [];
  });

  test("returns the URL of the node that hosts the instance", async () => {
    const res = await getInstanceNodeApiUrlAction(INSTANCE, NODE_B);
    expect(res).toEqual({ data: { apiUrl: "https://b.node.test" }, error: null });
  });

  test("refuses a link that names another node, without looking that node up", async () => {
    const res = await getInstanceNodeApiUrlAction(INSTANCE, NODE_A);
    expect(res.data).toBeNull();
    expect(lookups).not.toContain(NODE_A);
  });

  test("refuses an unknown instance", async () => {
    const res = await getInstanceNodeApiUrlAction("dddddddd-0000-4000-8000-000000000004", NODE_B);
    expect(res.data).toBeNull();
  });
});

describe("bad input", () => {
  beforeEach(() => {
    lookups = [];
  });

  test("ids that aren't ids are refused before any lookup", async () => {
    expect((await getInstanceNodeApiUrlAction("../admin", NODE_B)).data).toBeNull();
    expect((await createInstanceAction("not-a-node")).error).toBeString();
    expect((await deleteNodeAction("1; drop table obs_nodes")).error).toBeString();
    expect(lookups).toEqual([]);
  });

  // toggleInstanceAdminAction isn't tested here: subscriptions.test.ts mocks
  // it process-wide, so which copy this file gets depends on the run order.
  test("a page gets a node token for a ws-ticket only, and never for a bad target", async () => {
    for (const scope of ["files", "admin:instances"]) {
      expect(await mintAdminNodeTokenAction({ nodeId: NODE_A }, scope as never)).toEqual({ data: null, error: expect.any(String) });
    }
    expect(await mintAdminNodeTokenAction({ nodeId: "node-a" }, "admin:ws-ticket")).toEqual({ data: null, error: expect.any(String) });
    expect((await removeInstanceAdminAction(NODE_B, "not-an-instance")).error).toBeString();
    expect(lookups).toEqual([]);
  });

  test("instance options are bounded", async () => {
    const res = await createInstanceAction(NODE_A, { template: "x".repeat(500) });
    expect(res.data).toBeNull();
    expect(lookups).toEqual([]);
  });
});

describe("opening a customer's Cloud OBS", () => {
  const openDesktop = () => mintAdminNodeTokenAction({ instanceId: INSTANCE }, "admin:ws-ticket");
  const readPassword = () => getInstanceObsWsPasswordAdminAction(INSTANCE);
  const row = (action: string) => ({ actor_user_id: "admin-user", action, subject_user_id: OWNER, target: INSTANCE, result: "done" });

  // Before the test that opens it: the desktop's row is written once an hour.
  test("neither the desktop nor the password opens when it can't be put in the admin log", async () => {
    insert.mockRejectedValueOnce(new Error("no such table")).mockRejectedValueOnce(new Error("no such table"));
    const refused = { data: null, error: expect.stringContaining("nothing was opened") };
    expect(await openDesktop()).toEqual(refused);
    expect(await readPassword()).toEqual(refused);
  });

  test("the desktop adds one row, however often the page connects again", async () => {
    expect(await openDesktop()).toEqual({ data: { token: "node-token" }, error: null });
    await openDesktop();
    expect(logRows).toEqual([row("nodes.open-instance")]);
  });

  test("the OBS password adds one row, without the password", async () => {
    expect(await readPassword()).toEqual({ data: { password: "hunter2" }, error: null });
    expect(logRows).toEqual([row("nodes.read-obs-password")]);
  });

  test("a node's own numbers aren't anybody's screen", async () => {
    expect(await mintAdminNodeTokenAction({ nodeId: NODE_A }, "admin:ws-ticket")).toEqual({ data: { token: "node-token" }, error: null });
    expect(logRows).toEqual([]);
  });
});
