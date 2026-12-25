import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// A grant change brings the user's Cloud OBS containers and IRL ingest keys in
// line with their plan: losing the plan stops containers and turns ingest keys
// off (never deletes them), getting one back turns the keys on again.

type Before = {
  id: string;
  user_id: string;
  plan_id: string;
  status: string;
  current_period_end: string | null;
  grant_note: string | null;
  plans: { name: string; product_id: string };
};

const SUB = "11111111-0000-4000-8000-000000000001";
const USER = "22222222-0000-4000-8000-000000000002";

let before: Before;
let usersWithPlan: Set<string>;
let planLookupFails: boolean;
let keyChanges: { userId: string; active: boolean }[];
let stops: string[];
let reports: string[];
/** The user's live subscriptions before the change. */
let live: { id: string; plan_id: string; plans: { product_id: string } }[];
/** Every write to user_subscriptions and obs_instances, in order. */
let writes: unknown[];
/** Queries that answer with an error, by name. */
let broken: Set<string>;

const OK = { error: null, warnings: [] };
const LIMITS = {
  resolution: "1920x1080",
  fps: 60,
  max_instances: 1,
  memory_mb: 4096,
  cpu_quota: 200000,
  shm_size: "1g",
  vram_mb: 1500,
  config_template: "pro",
};

/** Records a write; answers like supabase-js, which returns errors instead of throwing. */
function write(name: string, args: unknown) {
  if (broken.has(name)) return { error: new Error(`${name} failed`) };
  writes.push([name, args]);
  return { error: null };
}

function subscription(productId = "cloud_obs"): Before {
  return {
    id: SUB,
    user_id: USER,
    plan_id: "plan-1",
    status: "active",
    current_period_end: null,
    grant_note: null,
    plans: { name: "Plan", product_id: productId },
  };
}

// Spread the real exports: bun shares module mocks across test files.
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string) => {
    reports.push(context);
  },
}));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => "admin-1" }));
const realIdentities = await import("@/lib/platform-events");
mock.module("@/lib/platform-events", () => ({ ...realIdentities, actorIdentity: async () => ({}), eventIdentity: async () => ({}) }));
// Spread the real exports: bun shares module mocks across test files, and
// nodes.test.ts imports the real actions from this module.
const realNodes = await import("@/actions/nodes/obs");
mock.module("@/actions/nodes/obs", () => ({
  ...realNodes,
  toggleInstanceAdminAction: async (_nodeId: string, instanceId: string) => {
    stops.push(instanceId);
    return { error: null };
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const realEvents = await import("@repo/supabase/queries/platform/events");
mock.module("@repo/supabase/queries/platform/events", () => ({ ...realEvents, logPlatformEvent: async () => {} }));

const realSubscriptions = await import("@repo/supabase/queries/subscriptions/subscriptions");
mock.module("@repo/supabase/queries/subscriptions/subscriptions", () => ({
  ...realSubscriptions,
  cancelSubscription: async (_client: unknown, id: string) => write("cancel", [id]),
  cancelSubscriptions: async (_client: unknown, ids: string[]) => write("cancel", ids),
  getUncanceledSubscriptionsForUser: async () => (broken.has("live") ? { data: null, error: new Error("live failed") } : { data: live, error: null }),
  getPlanLimits: async () => LIMITS,
  getPlanProductId: async () => {
    if (broken.has("plan")) throw new Error("plan failed");
    return before.plans.product_id;
  },
  getPlanWithProduct: async () => ({ id: before.plan_id, name: before.plans.name, product_id: before.plans.product_id }),
  getSubscriptionWithPlan: async () => {
    if (broken.has("load")) throw new Error("load failed");
    return before;
  },
  updateSubscriptionGrant: async (_client: unknown, _id: string, updates: unknown) => write("update", updates),
  upsertSubscriptionGrant: async (_client: unknown, row: unknown) => write("upsert", row),
  usersWithPlan: async (_client: unknown, userIds: string[], productId: string) => {
    if (planLookupFails) throw new Error("db down");
    expect(productId).toBe("cloud_obs");
    return new Set(userIds.filter((id) => usersWithPlan.has(id)));
  },
}));

const realObsNodes = await import("@repo/supabase/queries/obs-nodes/instances");
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...realObsNodes,
  listActiveObsInstancesByUser: async () => [{ id: "inst-1", node_id: "node-1", status: "running" }],
  updateObsInstancesByUser: async (_client: unknown, _userId: string, fields: unknown) => {
    if (write("instances", fields).error) throw new Error("instances failed");
  },
}));

const realIngest = await import("@repo/supabase/queries/ingest/ingest");
mock.module("@repo/supabase/queries/ingest/ingest", () => ({
  ...realIngest,
  setIngestKeysActiveForUser: async (_client: unknown, userId: string, active: boolean) => {
    if (broken.has("keys")) throw new Error("keys failed");
    keyChanges.push({ userId, active });
    return ["key-1"];
  },
}));

spyOn(await import("@/lib/users/user-auth"), "loadUserAuthState").mockImplementation(async () => ({
  lastSignInAt: null,
  bannedUntil: null,
  ban: null,
  providers: [],
  totpFactors: [],
}));

/** What happened to the user's Discord servers, in order. "after" names the servers that were active before the change. */
let discord: string[];
const discordAccess = await import("@/lib/users/discord-bot-access");
spyOn(discordAccess, "readActiveServers").mockImplementation(async (_client, userId) => {
  if (broken.has("servers")) throw new Error("servers failed");
  discord.push(`before ${userId}, writes: ${writes.length}`);
  return new Set(["1"]);
});
spyOn(discordAccess, "applyDiscordBotAccess").mockImplementation(async (_client, userId, activeBefore) => {
  discord.push(`after ${userId}, writes: ${writes.length}, active before: ${activeBefore ? [...activeBefore] : "not asked"}`);
  return ["bot warning"];
});

const { grantSubscriptionAction, revokeSubscriptionAction, updateSubscriptionAction } = await import("./subscriptions");

beforeEach(() => {
  before = subscription();
  usersWithPlan = new Set();
  planLookupFails = false;
  keyChanges = [];
  stops = [];
  reports = [];
  live = [];
  writes = [];
  broken = new Set();
  discord = [];
});

afterAll(() => mock.restore());

describe("revokeSubscriptionAction", () => {
  test("revoking the last Cloud OBS plan turns the user's ingest keys off and stops their containers", async () => {
    expect(await revokeSubscriptionAction(SUB)).toEqual(OK);
    expect(keyChanges).toEqual([{ userId: USER, active: false }]);
    expect(stops).toEqual(["inst-1"]);
  });

  test("another active Cloud OBS grant keeps the keys on and the containers running", async () => {
    usersWithPlan.add(USER);
    await revokeSubscriptionAction(SUB);
    expect(keyChanges).toEqual([{ userId: USER, active: true }]);
    expect(stops).toEqual([]);
  });

  test("a failed plan lookup leaves keys and containers alone, is reported and shown to the admin", async () => {
    planLookupFails = true;
    const res = await revokeSubscriptionAction(SUB);
    expect(res).toEqual({ error: null, warnings: [expect.stringContaining("Couldn't check their plan")] });
    expect(keyChanges).toEqual([]);
    expect(stops).toEqual([]);
    expect(reports).toContain("cloud-obs-access.plan-lookup");
  });

  test("revokes nothing when the plan can't be read first", async () => {
    broken.add("load");
    expect((await revokeSubscriptionAction(SUB)).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("revoking another product leaves ingest keys alone", async () => {
    before = subscription("ingest_server");
    await revokeSubscriptionAction(SUB);
    expect(keyChanges).toEqual([]);
    expect(stops).toEqual([]);
  });
});

describe("updateSubscriptionAction", () => {
  test("a past expiry ends the plan: it turns the ingest keys off", async () => {
    await updateSubscriptionAction(SUB, { status: "active", expiresAt: "2026-01-31T22:59:59.999Z", note: null });
    expect(keyChanges).toEqual([{ userId: USER, active: false }]);
    expect(stops).toEqual(["inst-1"]);
  });

  test("past_due still counts as a plan: a running stream may finish", async () => {
    usersWithPlan.add(USER);
    await updateSubscriptionAction(SUB, { status: "past_due", expiresAt: null, note: null });
    expect(keyChanges).toEqual([{ userId: USER, active: true }]);
    expect(stops).toEqual([]);
  });

  test("a change back to an active plan turns the ingest keys on", async () => {
    usersWithPlan.add(USER);
    await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null });
    expect(keyChanges).toEqual([{ userId: USER, active: true }]);
    expect(stops).toEqual([]);
  });

  test("leaves the end of the plan alone when only something else changed", async () => {
    before.current_period_end = "2027-03-05T18:00:00+00:00";
    await updateSubscriptionAction(SUB, { status: "active", note: "beta" });
    expect(writes).toEqual([["update", { status: "active", current_period_end: "2027-03-05T18:00:00+00:00", grant_note: "beta" }]]);
  });

  test("changes nothing when the plan can't be read first", async () => {
    broken.add("load");
    expect((await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null })).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("says so when the ingest keys stay off after the plan came back", async () => {
    usersWithPlan.add(USER);
    broken.add("keys");
    const res = await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null });
    expect(res).toEqual({ error: null, warnings: [expect.stringContaining("ingest keys are still off")] });
  });
});

describe("grantSubscriptionAction", () => {
  test("granting a Cloud OBS plan turns the user's ingest keys back on", async () => {
    usersWithPlan.add(USER);
    expect(await grantSubscriptionAction(USER, "plan-1", "active", null, null)).toEqual(OK);
    expect(keyChanges).toEqual([{ userId: USER, active: true }]);
    expect(stops).toEqual([]);
  });

  test("granting another product leaves ingest keys alone", async () => {
    before = subscription("ingest_server");
    await grantSubscriptionAction(USER, "plan-1", "active", null, null);
    expect(keyChanges).toEqual([]);
  });

  test("writes the new plan first, then cancels only the user's other plans for that product", async () => {
    before = subscription("ingest_server");
    live = [
      { id: "same-plan", plan_id: "plan-1", plans: { product_id: "ingest_server" } },
      { id: "old-plan", plan_id: "plan-0", plans: { product_id: "ingest_server" } },
      { id: "other-product", plan_id: "plan-9", plans: { product_id: "something_else" } },
    ];
    expect(await grantSubscriptionAction(USER, "plan-1", "trialing", "2099-01-31T22:59:59.999Z", "1 month")).toEqual(OK);
    expect(writes).toEqual([
      [
        "upsert",
        {
          user_id: USER,
          plan_id: "plan-1",
          status: "trialing",
          granted_by: "admin-1",
          grant_note: "1 month",
          current_period_end: "2099-01-31T22:59:59.999Z",
        },
      ],
      ["cancel", ["old-plan"]],
    ]);
  });

  test("keeps the old plan when the new one can't be written", async () => {
    live = [{ id: "old-plan", plan_id: "plan-0", plans: { product_id: "cloud_obs" } }];
    broken.add("upsert");
    expect((await grantSubscriptionAction(USER, "plan-1", "active", null, null)).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("grants nothing when the current plans can't be read", async () => {
    broken.add("live");
    expect((await grantSubscriptionAction(USER, "plan-1", "active", null, null)).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("grants nothing when the new plan can't be read, and doesn't say it is gone", async () => {
    broken.add("plan");
    expect(await grantSubscriptionAction(USER, "plan-1", "active", null, null)).toMatchObject({ error: "Couldn't grant the plan. Try again?" });
    expect(writes).toEqual([]);
  });

  test("tells the admin when the old plan is still active next to the new one", async () => {
    usersWithPlan.add(USER);
    live = [{ id: "old-plan", plan_id: "plan-0", plans: { product_id: "cloud_obs" } }];
    broken.add("cancel");
    const res = await grantSubscriptionAction(USER, "plan-1", "active", null, null);
    expect(res).toEqual({ error: null, warnings: [expect.stringContaining("old plan is still active")] });
  });

  test("refuses an end date that has passed, so the current plan isn't swapped for one that's over", async () => {
    live = [{ id: "old-plan", plan_id: "plan-0", plans: { product_id: "cloud_obs" } }];
    expect((await grantSubscriptionAction(USER, "plan-1", "active", "2020-01-01T00:00:00.000Z", null)).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("puts the new plan's limits on the user's existing instances", async () => {
    usersWithPlan.add(USER);
    await grantSubscriptionAction(USER, "plan-1", "active", null, null);
    expect(writes.at(-1)).toEqual([
      "instances",
      { config_template: "pro", resolution: "1920x1080", memory_mb: 4096, cpu_quota: 200000, shm_size: "1g", vram_allocated_mb: 1500 },
    ]);
  });

  test("says so when the instances keep the old plan's limits", async () => {
    usersWithPlan.add(USER);
    broken.add("instances");
    const res = await grantSubscriptionAction(USER, "plan-1", "active", null, null);
    expect(res).toEqual({ error: null, warnings: [expect.stringContaining("old limits")] });
  });
});

describe("a plan for the Discord bot", () => {
  beforeEach(() => {
    before = subscription("discord_bot");
  });
  const WARNED = { error: null, warnings: ["bot warning"] };

  test("a grant and a change look at the servers before and after the write", async () => {
    expect(await grantSubscriptionAction(USER, "discord_bot_invite", "active", null, null)).toEqual(WARNED);
    expect(await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null })).toEqual(WARNED);
    expect(discord).toEqual([
      `before ${USER}, writes: 0`,
      `after ${USER}, writes: 1, active before: 1`,
      `before ${USER}, writes: 1`,
      `after ${USER}, writes: 2, active before: 1`,
    ]);
  });

  test("a revoke only tells the bot, since it brings nothing back", async () => {
    expect(await revokeSubscriptionAction(SUB)).toEqual(WARNED);
    expect(discord).toEqual([`after ${USER}, writes: 1, active before: not asked`]);
  });

  test("changes nothing when the servers can't be read first", async () => {
    broken.add("servers");
    expect((await grantSubscriptionAction(USER, "discord_bot_invite", "active", null, null)).error).toBeString();
    expect((await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null })).error).toBeString();
    expect(writes).toEqual([]);
  });

  test("leaves Cloud OBS alone, and a Cloud OBS plan leaves Discord alone", async () => {
    await revokeSubscriptionAction(SUB);
    expect(keyChanges).toEqual([]);
    discord = [];
    before = subscription();
    usersWithPlan.add(USER);
    await grantSubscriptionAction(USER, "plan-1", "active", null, null);
    await updateSubscriptionAction(SUB, { status: "active", expiresAt: null, note: null });
    await revokeSubscriptionAction(SUB);
    expect(discord).toEqual([]);
  });
});
