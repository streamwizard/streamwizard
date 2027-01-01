import { queryTraefikSpeedCounts, queryTraefikStatusCounts, sharePct, slowPct, statusClass, SLOW_AFTER_SECONDS } from "@repo/metrics";
import type { AlertRule, Breach, EnvContext, RuleOverrides } from "../types";
import { appsWithContainers, capped, watchedApps } from "./app-data";
import { customRule, perTick } from "./builders";
import {
  APP_ERRORS_CRIT_PCT,
  APP_ERRORS_MIN,
  APP_ERRORS_WARN_PCT,
  APP_ERRORS_WINDOW,
  APP_SLOW_MIN,
  APP_SLOW_WARN_PCT,
  APP_SLOW_WINDOW,
} from "./thresholds";

// How the websites answer, as Traefik sees it. They don't count their own
// requests: a Next.js proxy runs before the answer exists, and Traefik already
// knows the status and the time of every request. Whether a site is up at all
// is for app.down and probe.fail: no visitors at night is not an outage.

const statusCounts = perTick(() => queryTraefikStatusCounts("all", APP_ERRORS_WINDOW));
const speedCounts = perTick(() => queryTraefikSpeedCounts("all", APP_SLOW_WINDOW));

/** The websites. rest-api counts its own errors and time (api.*). */
const WEBSITES = new Set(["web-streamwizard", "web-admin", "web-overlay"]);

/** The watched websites that run. One without a running container is app.down's. */
async function runningSites(ctx: EnvContext, staging: boolean) {
  return (await appsWithContainers(ctx, staging)).filter((a) => WEBSITES.has(a.app) && a.live.length > 0);
}

/** What Traefik passed on from each app; apps without any answer are left out. */
async function answersByApp(ctx: EnvContext): Promise<Map<string, { total: number; errors: number }>> {
  const answers = new Map<string, { total: number; errors: number }>();
  for (const { key, code, count } of await statusCounts(ctx)) {
    const app = answers.get(key) ?? { total: 0, errors: 0 };
    app.total += count;
    if (statusClass(code) === "5xx") app.errors += count;
    answers.set(key, app);
  }
  return answers;
}

/** Which open alerts are about a watched app that has no number now. */
async function withoutNumber(ctx: EnvContext, staging: boolean, openEntityIds: readonly string[], hasNumber: (id: string) => boolean): Promise<string[]> {
  const watched = new Set((await watchedApps(ctx, staging)).map((a) => a.key));
  return openEntityIds.filter((id) => watched.has(id) && !hasNumber(id));
}

/** Rules about what the websites answer, and how fast. */
export function websiteRules(overrides: RuleOverrides, staging: boolean): AlertRule[] {
  return [
    customRule(
      {
        id: "app.errors",
        title: "Website answers with errors",
        forTicks: 2,
        envs: ["prod"],
        warn: { default: APP_ERRORS_WARN_PCT, unit: "% of answers", direction: "above" },
        crit: { default: APP_ERRORS_CRIT_PCT, unit: "% of answers", direction: "above" },
        async evaluate(ctx, t) {
          const sites = await runningSites(ctx, staging);
          if (sites.length === 0) return [];
          const answers = await answersByApp(ctx);
          const breaches: Breach[] = [];
          for (const a of sites) {
            const { total, errors } = answers.get(a.key) ?? { total: 0, errors: 0 };
            const share = sharePct(errors, total);
            if (share === null || errors < APP_ERRORS_MIN) continue;
            if (!(share > t.warn) && !(share > t.crit)) continue;
            breaches.push({
              entityId: a.key,
              severity: capped(a.env, share > t.crit ? "crit" : "warn"),
              value: share,
              message: `${a.label} answered ${Math.round(errors)} of ${Math.round(total)} requests with an error (5xx) in ${APP_ERRORS_WINDOW}`,
            });
          }
          return breaches;
        },
        // No answers at all: nobody asked, or Traefik's numbers are missing.
        async withoutData(ctx, openEntityIds) {
          const answers = await answersByApp(ctx);
          return withoutNumber(ctx, staging, openEntityIds, (id) => (answers.get(id)?.total ?? 0) > 0);
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "app.slow",
        title: "Website answers slowly",
        forTicks: 2,
        envs: ["prod"],
        warn: { default: APP_SLOW_WARN_PCT, unit: `% over ${SLOW_AFTER_SECONDS} s`, direction: "above" },
        async evaluate(ctx, t) {
          const sites = await runningSites(ctx, staging);
          if (sites.length === 0) return [];
          const speeds = await speedCounts(ctx);
          return sites.flatMap((a): Breach[] => {
            const within = speeds.get(a.key) ?? {};
            const share = slowPct(within);
            const total = within["+Inf"] ?? 0;
            if (share === null || !(share > t.warn)) return [];
            const slow = Math.round((share / 100) * total);
            if (slow < APP_SLOW_MIN) return [];
            return [
              {
                entityId: a.key,
                severity: "warn",
                value: share,
                message: `${a.label} took over ${SLOW_AFTER_SECONDS} s for ${slow} of ${Math.round(total)} requests in ${APP_SLOW_WINDOW}`,
              },
            ];
          });
        },
        // No requests, or Traefik's histogram lost the step this rule reads.
        async withoutData(ctx, openEntityIds) {
          const speeds = await speedCounts(ctx);
          return withoutNumber(ctx, staging, openEntityIds, (id) => slowPct(speeds.get(id) ?? {}) !== null);
        },
      },
      overrides,
    ),
  ];
}
