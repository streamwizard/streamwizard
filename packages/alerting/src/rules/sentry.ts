import { z } from "zod";
import { TtlCache } from "@repo/ttl-cache";
import { alertConfig } from "../config";
import type { AlertRule, Breach, RuleOverrides } from "../types";
import { customRule } from "./builders";
import { SENTRY_REFUSED_WARN } from "./thresholds";

/**
 * Sentry refuses errors once the quota is used up, and nothing in Sentry itself
 * is loud about that. This rule asks Sentry's statistics how many it refused.
 * One organization serves every environment, so only prod asks.
 */

const REFRESH_MS = 60 * 60_000;
const TIMEOUT_MS = 10_000;

const StatsSchema = z.object({
  groups: z.array(
    z.object({
      by: z.object({ outcome: z.string(), reason: z.string().nullish() }),
      totals: z.object({ "sum(quantity)": z.number() }),
    }),
  ),
});
type Stats = z.infer<typeof StatsSchema>;

/**
 * The errors Sentry turned away because there were too many. After a refusal an
 * SDK holds its errors back for a while; those count too. What our own code
 * chose not to send doesn't.
 */
export function countRefused(stats: Stats): number {
  return stats.groups
    .filter(({ by }) => by.outcome === "rate_limited" || by.outcome === "abuse" || by.reason === "ratelimit_backoff")
    .reduce((sum, group) => sum + group.totals["sum(quantity)"], 0);
}

/** Where the organization of a DSN has its statistics; undefined for a DSN that isn't sentry.io's. */
export function statsUrl(dsn: string): string | undefined {
  const match = URL.canParse(dsn) ? /^o(\d+)\.ingest\.(?:([a-z0-9]+)\.)?sentry\.io$/.exec(new URL(dsn).hostname) : null;
  if (!match) return undefined;
  const [, organization, region] = match;
  const query = "statsPeriod=24h&interval=1h&field=sum(quantity)&category=error&groupBy=outcome&groupBy=reason";
  return `https://${region ? `${region}.` : ""}sentry.io/api/0/organizations/${organization}/stats_v2/?${query}`;
}

async function readRefused(url: string, token: string): Promise<number> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Sentry statistics answered ${res.status}`);
  return countRefused(StatsSchema.parse(await res.json()));
}

export function refusedBreaches(refused: number, allowed: number): Breach[] {
  if (refused <= allowed) return [];
  return [
    {
      entityId: "",
      severity: "warn",
      value: refused,
      message: `Sentry refused ${refused} errors in the last 24 hours, so new ones can be missing there. Look in Sentry which error repeats, and at the quota under Stats & Usage`,
    },
  ];
}

/** The count of the last 24 hours, read once an hour. */
const refusedByUrl = new TtlCache<number>({ ttlMs: REFRESH_MS, maxEntries: 1 });
let saidNotConfigured = false;

export function sentryRules(overrides: RuleOverrides): AlertRule[] {
  return [
    customRule(
      {
        id: "sentry.errors_refused",
        title: "Sentry refused errors",
        forTicks: 1,
        envs: ["prod"],
        warn: { default: SENTRY_REFUSED_WARN, unit: "errors / 24h", direction: "above" },
        async evaluate(_ctx, t) {
          const { sentryDsn, sentryStatsToken } = alertConfig;
          const url = sentryDsn && statsUrl(sentryDsn);
          if (!url || !sentryStatsToken) {
            if (!saidNotConfigured) console.log("[alerting] sentry.errors_refused is not configured: it needs SENTRY_STATS_TOKEN and a Sentry DSN");
            saidNotConfigured = true;
            return [];
          }
          const refused = await refusedByUrl.fetch(url, () => readRefused(url, sentryStatsToken));
          return refusedBreaches(refused ?? 0, t.warn);
        },
      },
      overrides,
    ),
  ];
}
