import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { EnvContext } from "../types";
import { NoDataError } from "./no-data";

let lastScrape: string | null = null;
let cpuSeries: { time: string; value: number }[] = [];
// Keep every other export real: bun's module mocks are process-wide, and
// other test files import @repo/metrics too.
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  querySupabaseLastScrape: async () => lastScrape,
  querySupabaseDbCpuPct: async () => cpuSeries,
  querySupabaseDbConnections: async () => [],
  querySupabaseMaxConnections: async () => 60,
  querySupabaseDeadlocks: async () => null,
}));

const { databaseRules } = await import("./database");

const NOW = new Date("2026-10-25T12:00:00Z");
const ctx = (): EnvContext => ({ env: "prod", now: NOW, supabase: {}, registry: {}, probeResults: new Map() }) as unknown as EnvContext;
const scrapeSilent = () => databaseRules({}).find((r) => r.id === "supabase.scrape_silent")!;
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

describe("supabase.scrape_silent", () => {
  beforeEach(() => {
    lastScrape = null;
  });

  test("fires when nothing was scraped in the 24h window", async () => {
    const breaches = await scrapeSilent().evaluate(ctx());
    expect(breaches).toHaveLength(1);
    expect(breaches[0]).toMatchObject({ entityId: "supabase", severity: "warn", value: 24 * 3600 });
  });

  test("fires when the last scrape is older than the threshold", async () => {
    lastScrape = minutesAgo(30);
    const breaches = await scrapeSilent().evaluate(ctx());
    expect(breaches).toHaveLength(1);
    expect(breaches[0]?.value).toBe(30 * 60);
  });

  test("stays quiet while scrapes are recent", async () => {
    lastScrape = minutesAgo(2);
    expect(await scrapeSilent().evaluate(ctx())).toEqual([]);
  });
});

describe("Supabase platform thresholds", () => {
  const evaluate = (id: string) => databaseRules({}).find((r) => r.id === id)!.evaluate(ctx());

  test("a series that stopped is no data, not a good reading", async () => {
    cpuSeries = [];
    for (const id of ["supabase.db_cpu", "supabase.connections", "supabase.deadlocks"]) {
      await expect(evaluate(id)).rejects.toBeInstanceOf(NoDataError);
    }
  });

  test("compares the newest reading", async () => {
    cpuSeries = [{ time: minutesAgo(5), value: 99 }, { time: minutesAgo(1), value: 1 }];
    expect(await evaluate("supabase.db_cpu")).toEqual([]);
  });
});
