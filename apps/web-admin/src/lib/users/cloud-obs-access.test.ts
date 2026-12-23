import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AdminContext } from "@/lib/auth/admin-context";
import type { UserAuthState } from "@/lib/users/user-auth";

// Cloud OBS containers and IRL ingest keys follow the plan: without one (or
// while banned) containers stop and keys go off, with one keys come back on.

const USER = "22222222-0000-4000-8000-000000000002";
const client = {} as AdminContext["adminClient"];

let hasPlan: boolean;
let auth: UserAuthState | null;
let broken: Set<"plan" | "keys" | "list" | "stop">;
let keyChanges: boolean[];
let stops: string[];
let instances: { id: string; node_id: string; status: string }[];

const fail = (what: string) => {
  throw new Error(`${what} failed`);
};

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  usersWithActiveSubscription: async (_client: unknown, userIds: string[], productId: string) => {
    if (broken.has("plan")) fail("plan");
    expect(productId).toBe("cloud_obs");
    return new Set(hasPlan ? userIds : []);
  },
}));
const realObsNodes = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realObsNodes,
  listActiveObsInstancesByUser: async () => (broken.has("list") ? fail("list") : instances),
}));
const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  setIngestKeysActiveForUser: async (_client: unknown, _userId: string, active: boolean) => {
    if (broken.has("keys")) fail("keys");
    keyChanges.push(active);
    return ["key-1"];
  },
}));
spyOn(await import("@/actions/nodes/obs"), "toggleInstanceAdminAction").mockImplementation(async (_nodeId, instanceId) => {
  stops.push(instanceId);
  return broken.has("stop") ? { data: null, error: "node down" } : { data: { status: "stopped" }, error: null };
});
spyOn(await import("@/lib/users/user-auth"), "loadUserAuthState").mockImplementation(async () => auth);

const { applyCloudObsPlan, suspendCloudObs } = await import("./cloud-obs-access");

const authState = (bannedUntil: string | null): UserAuthState => ({ lastSignInAt: null, bannedUntil, ban: null, providers: [], totpFactors: [] });

beforeEach(() => {
  hasPlan = true;
  auth = authState(null);
  broken = new Set();
  keyChanges = [];
  stops = [];
  instances = [{ id: "inst-1", node_id: "node-1", status: "running" }];
});

afterAll(() => mock.restore());

describe("applyCloudObsPlan", () => {
  test("with a plan, turns the ingest keys on and leaves containers running", async () => {
    expect(await applyCloudObsPlan(client, USER)).toEqual([]);
    expect(keyChanges).toEqual([true]);
    expect(stops).toEqual([]);
  });

  test("without a plan, stops containers and turns the keys off", async () => {
    hasPlan = false;
    expect(await applyCloudObsPlan(client, USER)).toEqual([]);
    expect(keyChanges).toEqual([false]);
    expect(stops).toEqual(["inst-1"]);
  });

  test("a plan doesn't turn anything on for a banned user", async () => {
    auth = authState("2126-01-01T00:00:00.000Z");
    expect(await applyCloudObsPlan(client, USER)).toEqual([expect.stringContaining("banned")]);
    expect(keyChanges).toEqual([false]);
    expect(stops).toEqual(["inst-1"]);
  });

  test("changes nothing and says so when the plan or the ban can't be read", async () => {
    broken.add("plan");
    expect(await applyCloudObsPlan(client, USER)).toHaveLength(1);
    broken.clear();
    auth = null;
    expect(await applyCloudObsPlan(client, USER)).toHaveLength(1);
    expect(keyChanges).toEqual([]);
    expect(stops).toEqual([]);
  });

  test("says so when the ingest keys stay off", async () => {
    broken.add("keys");
    expect(await applyCloudObsPlan(client, USER)).toEqual([expect.stringContaining("ingest keys are still off")]);
  });
});

describe("suspendCloudObs", () => {
  test("warns about an instance that is still starting, and stops the running one", async () => {
    instances.push({ id: "inst-2", node_id: "node-1", status: "creating" });
    expect(await suspendCloudObs(client, USER)).toEqual([expect.stringContaining("still starting")]);
    expect(stops).toEqual(["inst-1"]);
    expect(keyChanges).toEqual([false]);
  });

  test("says so when a container or the keys couldn't be stopped, and still does the other", async () => {
    broken = new Set(["stop"]);
    expect(await suspendCloudObs(client, USER)).toEqual([expect.stringContaining("OBS page")]);
    expect(keyChanges).toEqual([false]);

    broken = new Set(["list", "keys"]);
    expect(await suspendCloudObs(client, USER)).toEqual([expect.stringContaining("OBS page"), expect.stringContaining("ingest keys")]);
  });
});
