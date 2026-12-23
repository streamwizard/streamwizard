import { queryJobStatus, type JobStatus } from "@repo/metrics";
import type { AlertRule, Breach, RuleOverrides } from "../types";
import { customRule, perTick } from "./builders";
import { JOB_GRACE_MIN, JOB_MISSED_RUNS } from "./thresholds";

// rest-api's repeating jobs (apps/rest-api/src/lib/interval-job.ts). Each one
// says every few minutes that it is on and how often it should run, and writes
// a point per run that did its work.

const jobs = perTick(() => queryJobStatus());

const howLong = (ms: number) => (ms < 2 * 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`);

/**
 * job.stopped: a job that is on hasn't finished a run for `missedRuns` rounds.
 * After a restart every job gets JOB_GRACE_MIN first, however old its last run
 * is: an environment that was off for days starts with all of them late.
 */
export function stoppedJobBreaches(status: JobStatus[], nowMs: number, missedRuns: number): Breach[] {
  const graceMs = JOB_GRACE_MIN * 60_000;
  return status.flatMap(({ job, intervalMs, startedAt, lastRunAt }) => {
    const silentMs = nowMs - (lastRunAt ?? startedAt);
    if (nowMs - startedAt < graceMs || silentMs < missedRuns * intervalMs + graceMs) return [];
    return [
      {
        entityId: job,
        severity: "warn" as const,
        value: Math.round(silentMs / 1000),
        message: `The job ${job} should run every ${howLong(intervalMs)} but hasn't finished a run for ${howLong(silentMs)}`,
      },
    ];
  });
}

export function jobRules(overrides: RuleOverrides): AlertRule[] {
  return [
    customRule(
      {
        id: "job.stopped",
        title: "Background job stopped",
        forTicks: 2,
        envs: ["prod", "staging"],
        warn: { default: JOB_MISSED_RUNS, unit: "missed runs", direction: "above" },
        async evaluate(ctx, t) {
          return stoppedJobBreaches(await jobs(ctx), ctx.now.getTime(), t.warn);
        },
        // While other jobs report, one that doesn't is switched off.
        withoutData: async (ctx, openEntityIds) => ((await jobs(ctx)).length > 0 ? [] : [...openEntityIds]),
      },
      overrides,
    ),
  ];
}
