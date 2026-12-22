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
