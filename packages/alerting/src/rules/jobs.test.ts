import { describe, expect, test } from "bun:test";
import { jobStatusFromRows, type JobStatus } from "@repo/metrics";
import { stoppedJobBreaches } from "./jobs";
import { JOB_GRACE_MIN, JOB_MISSED_RUNS } from "./thresholds";

const NOW = Date.parse("2026-10-06T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => NOW - ms;

const hourly = (over: Partial<JobStatus> = {}): JobStatus => ({
  job: "asset-reconciler",
  intervalMs: HOUR,
  startedAt: ago(72 * HOUR),
  lastRunAt: ago(30 * MIN),
  ...over,
});
const breaches = (...status: JobStatus[]) => stoppedJobBreaches(status, NOW, JOB_MISSED_RUNS);

describe("job.stopped", () => {
  test("warns once a job missed two rounds", () => {
    expect(breaches(hourly({ lastRunAt: ago(2 * HOUR + 29 * MIN) }))).toEqual([]);
    expect(breaches(hourly({ lastRunAt: ago(3 * HOUR) }))).toEqual([
      {
        entityId: "asset-reconciler",
        severity: "warn",
        value: 10_800,
        message: "The job asset-reconciler should run every 60 min but hasn't finished a run for 3 h",
      },
    ]);
  });

  test("goes by the job's own interval", () => {
    const daily = hourly({ job: "cms-preview-links", intervalMs: 24 * HOUR, lastRunAt: ago(30 * HOUR) });
    expect(breaches(daily)).toEqual([]);
    expect(breaches({ ...daily, lastRunAt: ago(49 * HOUR) })).toHaveLength(1);
  });

  test("stays quiet on the first run of this release, and after a restart, however old the last run is", () => {
    expect(breaches(hourly({ startedAt: ago(0), lastRunAt: null }))).toEqual([]);
    expect(breaches(hourly({ startedAt: ago((JOB_GRACE_MIN - 1) * MIN), lastRunAt: ago(100 * HOUR) }))).toEqual([]);
    expect(breaches(hourly({ startedAt: ago((JOB_GRACE_MIN + 1) * MIN), lastRunAt: ago(100 * HOUR) }))).toHaveLength(1);
  });

  test("counts from the start for a job that never finished a run", () => {
    expect(breaches(hourly({ startedAt: ago(2 * HOUR), lastRunAt: null }))).toEqual([]);
    expect(breaches(hourly({ startedAt: ago(3 * HOUR), lastRunAt: null }))).toHaveLength(1);
  });
});

test("the points of a job become its status", () => {
  const active = { job: "social-stats", _time: new Date(ago(MIN)).toISOString() };
  const rows = [
    { ...active, _field: "interval_s", _value: "21600" },
    { ...active, _field: "active_s", _value: "3600" },
    { job: "social-stats", _field: "count", _value: "1", _time: new Date(ago(20 * MIN)).toISOString() },
    // Ran this week, but is switched off now.
    { job: "retired", _field: "count", _value: "1", _time: new Date(ago(HOUR)).toISOString() },
  ];
  expect(jobStatusFromRows(rows)).toEqual([
    { job: "social-stats", intervalMs: 6 * HOUR, startedAt: ago(61 * MIN), lastRunAt: ago(20 * MIN) },
  ]);
});
