import { beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";

/**
 * createInstance when the database refuses the insert: the capacity trigger
 * (20261208170000) catches launches that raced past the node pick, and the
 * route must tell that apart from a real failure.
 */

let insertError: unknown;
let reported: string[];

mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));
const realInstances = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realInstances,
  insertObsInstance: async (_client: unknown, fields: Record<string, unknown>) => {
    if (insertError) throw insertError;
    return { id: "i1", ...fields };
  },
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  isActiveSubscriptionOfUser: async () => true,
  getUserActiveSubscriptionId: async () => "sub1",
}));
mock.module("@/env", () => ({ env: { NODE_TOKEN_PUBLIC_JWKS: "{}" } }));
const realToken = await import("@/modules/obs-nodes/instances/instance-create-token");
mock.module("@/modules/obs-nodes/instances/instance-create-token", () => ({
  ...realToken,
  checkInstanceCreateToken: async () => ({ ok: true }),
}));
const realSecrets = await import("@/modules/obs-nodes/instances/secrets");
mock.module("@/modules/obs-nodes/instances/secrets", () => ({
  ...realSecrets,
  encryptPassword: () => ({ ciphertext: "c", iv: "i", tag: "t" }),
  generateVncPassword: () => "vnc",
}));

let createInstance: typeof import("@/modules/obs-nodes/instances/crud").createInstance;

beforeAll(async () => {
  ({ createInstance } = await import("@/modules/obs-nodes/instances/crud"));
});

beforeEach(() => {
  insertError = null;
  reported = [];
});

const input = () => ({
  nodeId: "n1",
  createToken: "token",
  fields: { user_id: "u1", subscription_id: "sub1", obs_ws_password: "pw" } as never,
});

describe("createInstance", () => {
  it("creates the instance", async () => {
    expect((await createInstance(input())).ok).toBe(true);
  });

  it("reports a full node as at_capacity, unreported", async () => {
    insertError = { code: "P0001", message: "obs node is full", hint: "obs_node_full" };
    expect(await createInstance(input())).toEqual({ ok: false, reason: "at_capacity", limit: "obs_node_full" });
    expect(reported).toHaveLength(0);
  });

  it("reports the plan's instance cap as at_capacity", async () => {
    insertError = { code: "P0001", message: "plan instance limit reached", hint: "obs_instance_limit" };
    expect(await createInstance(input())).toEqual({ ok: false, reason: "at_capacity", limit: "obs_instance_limit" });
  });

  it("keeps any other database error generic and reported", async () => {
    insertError = { code: "23505", message: "duplicate key", hint: null };
    expect(await createInstance(input())).toEqual({ ok: false, reason: "failed" });
    expect(reported).toEqual(["obs-nodes.instances.create"]);
  });
});
