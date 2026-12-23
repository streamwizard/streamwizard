import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash, randomBytes } from "crypto";

// A node gets a user's Twitch stream key and plan answer only while it hosts
// an instance of that user. The real routes, so node auth is part of it.

const HOSTED = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";
const NODE_KEY = `user-scope-test-${randomBytes(8).toString("hex")}`;
const NODE_KEY_HASH = createHash("sha256").update(NODE_KEY).digest("hex");

mock.module("@/env", () => ({ env: {} }));

const nodeKeys = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
const instances = await import("@repo/supabase/queries/obs-nodes/instances");
const subscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
const twitchStreamKey = await import("@/modules/obs-nodes/instances/twitch-stream-key");
const { obsNodeRoutes } = await import("@/modules/obs-nodes/routes");

/** Users whose stream key or plan was looked up. */
let lookedUp: string[];

beforeAll(() => {
  spyOn(nodeKeys, "lookupNodeByApiKeyHash").mockImplementation(async (_client, hash) => (hash === NODE_KEY_HASH ? "node-a" : null));
  spyOn(instances, "userHasInstanceOnNode").mockImplementation(
    async (_client, userId, nodeId) => userId === HOSTED && nodeId === "node-a",
  );
  spyOn(twitchStreamKey, "getStreamKeyForUser").mockImplementation(async (userId) => {
    lookedUp.push(userId);
    return { key: "live_key", reason: "granted" };
  });
  // Both plan lookups answer the same, so the test holds for either.
  spyOn(subscriptions, "getUserActiveSubscriptionId").mockImplementation(async (_client, userId) => {
    lookedUp.push(userId);
    return "sub-1";
  });
  spyOn(subscriptions, "usersWithActiveSubscription").mockImplementation(async (_client, userIds) => {
    lookedUp.push(...userIds);
    return new Set(userIds);
  });
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  lookedUp = [];
});

const get = (path: string, key = NODE_KEY) => obsNodeRoutes.request(path, { headers: { Authorization: `Bearer ${key}` } });

describe.each([
  ["stream-key", { key: "live_key", reason: "granted" }],
  ["cloud-obs-access", { can_interact: true }],
])("GET /users/:userId/%s", (route, answer) => {
  it("answers for a user with an instance on the calling node", async () => {
    const res = await get(`/users/${HOSTED}/${route}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(answer);
  });

  it("refuses a user without one, before looking anything up", async () => {
    const res = await get(`/users/${ELSEWHERE}/${route}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    expect(lookedUp).toEqual([]);
  });

  it("refuses an unknown node key", async () => {
    expect((await get(`/users/${HOSTED}/${route}`, "not-a-node-key")).status).toBe(401);
    expect(lookedUp).toEqual([]);
  });
});
