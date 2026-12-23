import { beforeEach, describe, expect, it, mock } from "bun:test";

const NODE = "node-a";
const USER = "user-1";

let onNode: boolean;
let subscriptions: { data: unknown[] | null; error: Error | null };

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realInstances = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realInstances,
  userHasInstanceOnNode: async () => onNode,
}));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  usersWithActiveSubscription: async (_c: unknown, userIds: string[], productId: string) => {
    if (subscriptions.error) throw subscriptions.error;
    return new Set(productId === "cloud_obs" && subscriptions.data?.length ? userIds : []);
  },
}));

const { getCloudObsAccess } = await import("./users");

beforeEach(() => {
  onNode = true;
  subscriptions = { data: [{}], error: null };
});

describe("getCloudObsAccess", () => {
  it("lets a user with an active plan start", async () => {
    expect(await getCloudObsAccess(NODE, USER)).toEqual({ canInteract: true });
  });

  it("refuses a user without one", async () => {
    subscriptions = { data: [], error: null };
    expect(await getCloudObsAccess(NODE, USER)).toEqual({ canInteract: false });
  });

  it("throws when the plan can't be read, so the node hears an error and not a refusal", async () => {
    subscriptions = { data: null, error: new Error("db down") };
    await expect(getCloudObsAccess(NODE, USER)).rejects.toThrow("db down");
  });

  it("has no answer for a user without an instance on this node", async () => {
    onNode = false;
    expect(await getCloudObsAccess(NODE, USER)).toBeNull();
  });
});
