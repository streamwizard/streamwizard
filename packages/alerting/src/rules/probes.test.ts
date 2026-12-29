import { expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import type { EnvContext, ProbeResult } from "../types";
import { probeRules } from "./probes";

const context = (...probes: Omit<ProbeResult, "latencyMs">[]): EnvContext => ({
  env: "prod",
  now: new Date("2026-12-29T12:00:00Z"),
  supabase: {} as SupabaseClient<Database>,
  registry: { obsNodes: [], ingestNodes: [], services: [], liveIngestSessions: [], anyChannelLive: false, proxmoxVmAlertSettings: [] },
  probeResults: new Map(probes.map((probe) => [probe.id, { ...probe, latencyMs: 1 }])),
});

const breachesOf = (ruleId: string, ctx: EnvContext) => probeRules({}).find((rule) => rule.id === ruleId)!.evaluate(ctx);

test("an app that reaches everything gives no alert", async () => {
  expect(await breachesOf("probe.app_not_ready", context({ id: "site:ready", ok: true, ready: true, unreachable: [] }))).toEqual([]);
});

test("an app that runs without its database only warns, and says what is missing", async () => {
  const ctx = context({ id: "site", ok: true }, { id: "site:ready", ok: true, ready: false, unreachable: ["database", "rest-api"] });
  expect(await breachesOf("probe.app_not_ready", ctx)).toEqual([
    { entityId: "site", severity: "warn", message: "site runs, but can't reach database and rest-api" },
  ]);
  expect(await breachesOf("probe.fail", ctx)).toEqual([]);
});

test("an app that is down gives one alert, not two", async () => {
  const ctx = context({ id: "site", ok: false, statusCode: 502 }, { id: "site:ready", ok: false, statusCode: 502 });
  expect(await breachesOf("probe.app_not_ready", ctx)).toEqual([]);
  expect((await breachesOf("probe.fail", ctx)).map((breach) => breach.entityId)).toEqual(["site"]);
});

test("a bot that lost Discord is not a web app", async () => {
  expect(await breachesOf("probe.app_not_ready", context({ id: "discord-bot", ok: true, ready: false }))).toEqual([]);
});
