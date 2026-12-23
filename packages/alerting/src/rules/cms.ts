import { queryCmsEvents, queryLastWriteByTag, type CmsEventCount, type LastWriteByTag } from "@repo/metrics";
import type { AlertRule, Breach, RuleOverrides } from "../types";
import { customRule, perTick } from "./builders";
import { CMS_REFRESH_MISSED_WARN, CMS_REFRESH_MISSED_WINDOW, CMS_SCHEDULER_SILENT_MIN } from "./thresholds";

/** The job tag rest-api's CMS scheduler writes on job_run. */
const SCHEDULER_JOB = "cms-scheduler";

/**
 * cms.scheduler_silent: the job that puts scheduled posts live finished runs
 * in the window but none for silentMin minutes. Covers a scheduler that
 * stopped as well as one whose runs all fail. No runs at all in the window is
 * an environment that doesn't run it, not an outage, unless the alert is
 * already open.
 */
export function schedulerSilentBreaches(lastRuns: LastWriteByTag[], nowMs: number, silentMin: number): Breach[] {
  const lastRun = lastRuns.find((run) => run.tagValue === SCHEDULER_JOB);
  const silentMs = nowMs - new Date(lastRun?.lastSeen ?? "").getTime();
  if (Number.isNaN(silentMs) || silentMs < silentMin * 60_000) return [];
  return [
    {
      entityId: "",
      severity: "crit",
      value: Math.round(silentMs / 1000),
      message: `The CMS scheduler hasn't finished a run for ${Math.round(silentMs / 60_000)}m; scheduled posts don't go live until it does`,
    },
  ];
}

/**
 * cms.refresh_missed: the site didn't confirm a refresh of its cached pages in
 * an hour of trying. The pages expire on their own by then, but the next
 * change will be just as late.
 */
export function refreshMissedBreaches(events: CmsEventCount[], allowed: number): Breach[] {
  const missed = events.find(({ event }) => event === "refresh_missed")?.count ?? 0;
  if (missed <= allowed) return [];
  const subject = missed === 1 ? "1 change" : `${missed} changes`;
  return [
    {
      entityId: "",
      severity: "warn",
      value: missed,
      message: `The site never confirmed ${subject} to blog posts or guides; visitors saw the old pages for up to an hour. Check that it is up and that CMS_REVALIDATE_SECRET is the same everywhere`,
    },
  ];
}

const lastRuns = perTick(() => queryLastWriteByTag("job_run", "job", "24h"));

/** Blog and guides rules. */
export function cmsRules(overrides: RuleOverrides): AlertRule[] {
  return [
    customRule(
      {
        id: "cms.scheduler_silent",
        title: "CMS scheduler stopped",
        forTicks: 1,
        envs: ["prod", "staging"],
        crit: { default: CMS_SCHEDULER_SILENT_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          return schedulerSilentBreaches(await lastRuns(ctx), ctx.now.getTime(), t.crit);
        },
        withoutData: async (ctx, openEntityIds) =>
          (await lastRuns(ctx)).some((run) => run.tagValue === SCHEDULER_JOB) ? [] : [...openEntityIds],
      },
      overrides,
    ),
    customRule(
      {
        id: "cms.refresh_missed",
        title: "Site missed a CMS refresh",
        forTicks: 1,
        envs: ["prod", "staging"],
        warn: { default: CMS_REFRESH_MISSED_WARN, unit: "", direction: "above" },
        async evaluate(_ctx, t) {
          return refreshMissedBreaches(await queryCmsEvents(CMS_REFRESH_MISSED_WINDOW), t.warn);
        },
      },
      overrides,
    ),
  ];
}
