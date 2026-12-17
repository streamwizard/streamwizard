import { Point } from "@influxdata/influxdb-client";
import { pushPoint } from "./influx-client";

export type WorkflowJobOutcome = "completed" | "failed" | "retried" | "ignored";

// workflow-engine queue counters and job durations. Cardinality is bounded:
// three queues x four outcomes, never tagged by user or workflow.
export function trackWorkflowJob(queue: string, outcome: WorkflowJobOutcome, durationMs: number): void {
  const point = new Point("workflow_job")
    .tag("service", "workflow-engine")
    .tag("queue", queue)
    .tag("outcome", outcome)
    .intField("count", 1)
    .floatField("duration_ms", durationMs);
  pushPoint(point);
}
