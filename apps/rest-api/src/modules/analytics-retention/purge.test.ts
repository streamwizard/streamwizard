import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createUnusedProfilesApi, postHogDeleteConfig } from "@/modules/analytics-retention/client";
import { createAnalyticsPurge } from "@/modules/analytics-retention/purge";

/** A PostHog that keeps profiles, answers the job's questions from them and really deletes. */

interface Profile {
  ids: string[];
  createdAt: Date;
  /** What PostHog still has of it. */
  events: { event: string; at: Date }[];
}

const NOW = new Date("2028-06-15T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
const account = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

let profiles: Profile[] = [];
let deletions: string[][] = [];
let status = 200;
/** PostHog says it found nobody, whatever it is asked to delete. */
let findsNobody = false;

/** Reads the conditions out of the query, so a query that asks for less finds more. */
function matching(hogql: string): Profile[] {
  const period = /INTERVAL (\d+) MONTH/.exec(hogql);
  if (!period) return profiles;
  const since = new Date(NOW);
  since.setUTCMonth(since.getUTCMonth() - Number(period[1]));
  const without = [...hogql.matchAll(/'([\w$]+)'/g)].map(([, name]) => name!);
  const isUse = (event: string) => !without.some((name) => event === name || (name.endsWith("_") && event.startsWith(name)));
  const madeBefore = hogql.includes("created_at < now() - INTERVAL");
  const noEventSince = hogql.includes("id NOT IN (SELECT person_id FROM events WHERE timestamp >= now() - INTERVAL");
  return profiles.filter(
    ({ createdAt, events }) =>
      (!madeBefore || createdAt < since) && (!noEventSince || !events.some(({ event, at }) => at >= since && isUse(event))),
  );
}

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.headers.get("authorization") !== "Bearer phx_key") return new Response("no", { status: 401 });
    if (status !== 200) return Response.json({ detail: "refused" }, { status });
    if (pathname === "/api/projects/7/query/") {
      const { query: { query: hogql } } = (await request.json()) as { query: { query: string } };
      const found = matching(hogql);
      if (hogql.startsWith("SELECT count() FROM persons")) return Response.json({ results: [[found.length]] });
      const limit = Number(/LIMIT (\d+)$/.exec(hogql)![1]);
      return Response.json({ results: found.slice(0, limit).map(({ ids }, n) => [`person-${n}`, ids]) });
    }
    if (pathname === "/api/projects/7/persons/bulk_delete/") {
      const call = (await request.json()) as { distinct_ids: string[]; delete_events?: boolean; delete_recordings?: boolean };
      const ids = call.distinct_ids;
      deletions.push(ids);
      if (findsNobody) return Response.json({ persons_found: 0 }, { status: 202 });
      const found = profiles.filter((profile) => profile.ids.some((id) => ids.includes(id)));
      // Events and recordings only go when the call says so.
      if (call.delete_events && call.delete_recordings) profiles = profiles.filter((profile) => !found.includes(profile));
      return Response.json({ persons_found: found.length }, { status: 202 });
    }
    return new Response("not found", { status: 404 });
  },
});
const log = spyOn(console, "log").mockImplementation(() => {});
afterAll(async () => {
  log.mockRestore();
  await server.stop(true);
});

const profile = (n: number, lastEvent: number | null, created = 800): Profile => ({
  ids: [account(n)],
  createdAt: daysAgo(created),
  events: lastEvent === null ? [] : [{ event: "account_active", at: daysAgo(lastEvent) }],
});
const left = () => profiles.map(({ ids }) => ids[0]!);

/** One run, with what our own database knows about the accounts. */
function run(seen: Record<string, Date> = {}, signal = new AbortController().signal) {
  const config = postHogDeleteConfig({ POSTHOG_API_HOST: server.url.origin, POSTHOG_PROJECT_ID: "7", POSTHOG_DELETE_API_KEY: "phx_key" });
  const purge = createAnalyticsPurge({
    posthog: createUnusedProfilesApi(config!),
    lastActivity: async (userId) => seen[userId] ?? null,
    now: () => NOW,
  });
  return purge(signal);
}

beforeEach(() => {
  profiles = [];
  deletions = [];
  status = 200;
  findsNobody = false;
  log.mockClear();
});

describe("analytics after 12 months", () => {
  it("deletes a profile nobody used for 12 months, with its events and recordings", async () => {
    // 1 is the old one, 2 was here last month, 3 is new, 4 has no events left in PostHog.
    profiles = [profile(1, 400), profile(2, 30), profile(3, null, 2), profile(4, null)];
    expect(await run()).toEqual({ deleted: 2, kept: 0 });
    expect(left()).toEqual([account(2), account(3)]);
    expect(log.mock.calls).toEqual([["[analytics-retention] 2 of 4 profiles weren't used for 12 months"]]);

    // The next run has nothing to do, and says so.
    expect(await run()).toEqual({ deleted: 0, kept: 0 });
    expect(log.mock.calls.at(-1)).toEqual(["[analytics-retention] 0 of 2 profiles weren't used for 12 months"]);
    expect(deletions).toHaveLength(1);
  });

  it("doesn't take our own events or PostHog's emails for use", async () => {
    const quiet = profile(1, 400);
    for (const event of ["plan_changed", "account_deleted", "$workflows_email_sent"]) quiet.events.push({ event, at: daysAgo(3) });
    profiles = [quiet, profile(2, 3)];
    expect(await run()).toEqual({ deleted: 1, kept: 0 });
    expect(left()).toEqual([account(2)]);
  });

  it("keeps the day before, and an account our own database saw", async () => {
    const streams = profile(2, 400);
    // The browser's id comes first: the account is one of the others.
    streams.ids = ["0190b2c4-0000-7000-8000-000000000000", account(2)];
    profiles = [profile(1, 364), streams, profile(3, 400)];
    expect(await run({ [account(2)]: daysAgo(10), [account(3)]: daysAgo(500) })).toEqual({ deleted: 1, kept: 1 });
    expect(left()).toEqual([account(1), streams.ids[0]!]);
  });

  it("deletes at most 100 a run, in steps of 20", async () => {
    profiles = [...Array.from({ length: 130 }, (_, n) => profile(n, 400)), ...Array.from({ length: 870 }, (_, n) => profile(1000 + n, 5))];
    expect(await run()).toEqual({ deleted: 100, kept: 0 });
    expect(deletions.map((ids) => ids.length)).toEqual([20, 20, 20, 20, 20]);
    expect(await run()).toEqual({ deleted: 30, kept: 0 });
    expect(profiles).toHaveLength(870);
  });

  it("deletes nothing when too much looks unused", async () => {
    profiles = [...Array.from({ length: 60 }, (_, n) => profile(n, 400)), ...Array.from({ length: 100 }, (_, n) => profile(1000 + n, 5))];
    await expect(run()).rejects.toThrow("Nothing deleted: 60 of 160");
    expect(deletions).toEqual([]);
  });

  it("stops when PostHog refuses and when rest-api stops", async () => {
    profiles = [profile(1, 400)];
    expect(await run({}, AbortSignal.abort())).toEqual({ deleted: 0, kept: 0 });
    status = 403;
    await expect(run()).rejects.toThrow("status 403");
    expect(left()).toEqual([account(1)]);
  });

  it("says so when a deletion finds nobody, instead of trying the rest", async () => {
    profiles = Array.from({ length: 20 }, (_, n) => profile(n, 400));
    findsNobody = true;
    await expect(run()).rejects.toThrow("found none");
    expect(deletions).toHaveLength(1);
  });

  it("is off without the key or the project", () => {
    const POSTHOG_API_HOST = "https://eu.posthog.com";
    expect(postHogDeleteConfig({ POSTHOG_API_HOST, POSTHOG_PROJECT_ID: "7" })).toBeNull();
    expect(postHogDeleteConfig({ POSTHOG_API_HOST, POSTHOG_DELETE_API_KEY: "phx_key" })).toBeNull();
  });
});
