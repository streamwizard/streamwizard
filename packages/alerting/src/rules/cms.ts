import { queryLastWriteByTag, type LastWriteByTag } from "@repo/metrics";
import type { AlertRule, Breach, RuleOverrides } from "../types";
import { customRule } from "./builders";
import { CMS_SCHEDULER_SILENT_MIN } from "./thresholds";

/** The job tag rest-api's CMS scheduler writes on job_run. */
const SCHEDULER_JOB = "cms-scheduler";

/**
 * cms.scheduler_silent: the job that puts scheduled posts live finished runs
 * in the window but none for silentMin minutes. Covers a scheduler that
 * stopped as well as one whose runs all fail. No runs at all in the window is
 * an environment that doesn't run it, not an outage.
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
          return schedulerSilentBreaches(await queryLastWriteByTag("job_run", "job", "24h"), ctx.now.getTime(), t.crit);
        },
      },
      overrides,
    ),
  ];
}
