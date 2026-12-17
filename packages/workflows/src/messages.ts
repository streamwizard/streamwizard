import { z } from "zod";
import { NeutralEventSchema } from "./events/types";

/**
 * Messages that travel through ws-server between the dashboard and the
 * engine. The dashboard's server actions send the first two with
 * `/internal/broadcast`; the engine reads them from its consumer socket. The
 * engine pushes run progress into the streamer's room for the builder's
 * "Try it" view and the live history.
 */

export const WORKFLOW_MESSAGE_TYPES = {
  /** dashboard → engine: run one workflow now ("Try it", "Replay this event"). */
  test: "workflow.test",
  /** dashboard → engine (and the bot's next cache refresh): a workflow was saved, switched or deleted. */
  changed: "workflow.changed",
  /** engine → the streamer's room: one step finished, or the run ended. */
  run: "workflow.run",
} as const;

const uuid = z.guid();

export const WorkflowTestMessageSchema = z.object({
  workflowId: uuid,
  /** A sample event (Try it) or a stored one (replay), with a fresh id. */
  event: NeutralEventSchema,
  source: z.enum(["try_it", "replay"]),
});
export type WorkflowTestMessage = z.infer<typeof WorkflowTestMessageSchema>;

export const WorkflowChangedMessageSchema = z.object({ workflowId: uuid });
export type WorkflowChangedMessage = z.infer<typeof WorkflowChangedMessageSchema>;

const outcome = z.enum(["ok", "skipped", "failed", "rescheduled"]);
const status = z.enum(["succeeded", "failed", "skipped", "cancelled"]);

export const WorkflowRunMessageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("step"),
    runId: uuid,
    workflowId: uuid,
    test: z.boolean(),
    seq: z.number().int().min(1),
    nodeId: z.string().max(40),
    outcome,
    message: z.string().max(500).nullable(),
  }),
  z.object({
    kind: z.literal("finished"),
    runId: uuid,
    workflowId: uuid,
    test: z.boolean(),
    status,
    error: z.string().max(500).nullable(),
  }),
]);
export type WorkflowRunMessage = z.infer<typeof WorkflowRunMessageSchema>;

/** Event ids for runs started from the dashboard, so they never collide with a real Twitch message id. */
export function dashboardEventId(source: WorkflowTestMessage["source"]): string {
  return `${source}-${crypto.randomUUID()}`;
}
