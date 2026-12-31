import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServerTestClient } from "../../lib/server-test-client";
import { createTestClient } from "../../lib/test-client";
import { getAdminUser, listUsers } from "../users/admin-users";
import { planCounts } from "./plan-rule";
import {
  getSubscriptionLimits,
  getUserActiveSubscriptionId,
  getUserAssetQuotaMb,
  isActiveSubscriptionOfUser,
  usersWithActiveSubscription,
  usersWithPlan,
} from "./subscriptions";

// The rows come from the database test of public.plan_counts(), so the rule in
// TypeScript and the one in SQL are held to the same answers. That test checks
// the SQL side on a real database.

const SQL_TEST = join(import.meta.dir, "../../../../../supabase/tests/database/plan_rule.test.sql");
const ROW = /^\s*\('([^']+)',\s*'(\w+)',\s*(?:NULL|'(-?\d+) (minute|days)'),\s*(true|false),\s*(true|false)\)[,;]$/gm;
const UNIT_MS = { minute: 60_000, days: 86_400_000 };

const now = Date.now();
const cases = [...readFileSync(SQL_TEST, "utf8").matchAll(ROW)].map(([, name, status, amount, unit, counts, mayStart], i) => ({
  name: name!,
  userId: `user-${i}`,
  status: status!,
  periodEnd: amount === undefined ? null : new Date(now + Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS]).toISOString(),
  counts: counts === "true",
  mayStart: mayStart === "true",
}));
const userIds = cases.map((c) => c.userId);
const holders = cases.filter((c) => c.counts).map((c) => c.userId);
const starters = cases.filter((c) => c.mayStart).map((c) => c.userId);

const users = cases.map((c) => ({ id: c.userId, name: c.name, email: null, avatar_url: null, created_at: "2026-01-01T00:00:00Z", user_roles: [] }));
const tables = {
  users,
  user_subscriptions: cases.map((c) => ({
    id: `sub-of-${c.userId}`,
    user_id: c.userId,
    status: c.status,
    current_period_end: c.periodEnd,
    plans: { id: "pro", name: "Pro", product_id: "cloud_obs", limits: { storage: { asset_quota_mb: 500 } } },
  })),
};
const client = createTestClient(tables);

/** The users for whom `ask` says yes. */
async function usersWith(ask: (userId: string) => Promise<unknown>): Promise<string[]> {
  const answers = await Promise.all(userIds.map(async (id) => ((await ask(id)) ? [id] : [])));
  return answers.flat();
}

describe("the rows of the database test", () => {
  test("are all read", () => {
    const lines = readFileSync(SQL_TEST, "utf8").match(/^\s*\('.*(true|false)\)[,;]$/gm) ?? [];
    expect(cases.length).toBe(lines.length);
    expect(cases.map((c) => c.name)).toContain("active, ended yesterday");
    expect(holders.length).toBeGreaterThan(0);
    expect(holders.length).toBeLessThan(cases.length);
  });
});

describe("planCounts", () => {
  test.each(cases)("$name: $counts", ({ status, periodEnd, counts }) => {
    expect(planCounts(status, periodEnd, new Date(now))).toBe(counts);
  });
});

describe("who has a plan", () => {
  test("the users who may keep what is running", async () => {
    expect([...(await usersWithPlan(client, userIds, "cloud_obs"))]).toEqual(holders);
    expect((await usersWithPlan(client, userIds, "ingest_server")).size).toBe(0);
  });

  test("the storage quota of a plan", async () => {
    expect(await usersWith((id) => getUserAssetQuotaMb(client, id))).toEqual(holders);
  });

  // Its filter and number come from admin_find_users, which asks public.plan_counts() itself.
  test("the badges on the users page of the admin", async () => {
    const everyone = await listUsers(createServerTestClient(tables, { admin_find_users: users }).client, {}, 1, 100);
    expect(everyone.users.filter((user) => user.plans.length > 0).map((user) => user.id)).toEqual(holders);
  });

  test("a user's own page in the admin", async () => {
    expect(await usersWith(async (id) => (await getAdminUser(client, id))?.subscriptions[0]?.counts)).toEqual(holders);
  });
});

describe("who may start something", () => {
  test("every lookup gives the same answer", async () => {
    expect([...(await usersWithActiveSubscription(client, userIds, "cloud_obs"))]).toEqual(starters);
    expect(await usersWith((id) => getUserActiveSubscriptionId(client, id, "cloud_obs"))).toEqual(starters);
    expect(await usersWith((id) => isActiveSubscriptionOfUser(client, `sub-of-${id}`, id, "cloud_obs"))).toEqual(starters);
    expect(await usersWith((id) => getSubscriptionLimits(client, `sub-of-${id}`, "cloud_obs"))).toEqual(starters);
  });

  test("a plan for another product doesn't count", async () => {
    expect((await usersWithActiveSubscription(client, userIds, "ingest_server")).size).toBe(0);
  });
});
