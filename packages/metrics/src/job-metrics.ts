import { Point } from "@influxdata/influxdb-client";
import { pushPoint } from "./influx-client";

/**
 * One point each time a background job finishes a run that did its work. The
 * alert engine treats a gap in these as a job that stopped, so don't write one
 * for a run that failed.
 */
export function trackJobRun(job: string): void {
  pushPoint(new Point("job_run").tag("job", job).intField("count", 1));
}

/** How often a started job calls trackJobActive(). */
export const JOB_ACTIVE_REPORT_MS = 5 * 60_000;

/**
 * Says that this process has the job switched on, and how often it should run.
 * The alert engine compares it with the job's last job_run point; a job that is
 * switched off or removed stops writing these, so it isn't missed.
 */
export function trackJobActive(job: string, { intervalMs, startedAt }: { intervalMs: number; startedAt: number }): void {
  pushPoint(
    new Point("job_active")
      .tag("job", job)
      .intField("interval_s", Math.round(intervalMs / 1000))
      .intField("active_s", Math.round((Date.now() - startedAt) / 1000)),
  );
}
