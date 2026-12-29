import { QUEUE_TURN } from "@repo/commands/messages";
import { z } from "zod";
import { IngestStatsPayloadSchema } from "@repo/schemas/streamwizard-events";
import { type ConsumerEventOf, ingestSessionEndedPayloadSchema, parseConsumerFrame } from "@repo/schemas/ws-server";
import { WORKFLOW_MESSAGE_TYPES, WorkflowChangedMessageSchema, WorkflowTestMessageSchema } from "@repo/workflows/messages";

/**
 * The engine's side of ws-server's consumer feed: the dashboard's "Try it" /
 * "Replay" requests and "workflow changed" pushes, sent with
 * `/internal/broadcast` by its server actions. The `userId` is the room the
 * dashboard broadcast to (its signed-in user); the workflow is checked to be
 * theirs before anything runs. The live stats of every camera on our ingest
 * server come over the same feed, for the camera triggers (modules/camera).
 */

const CONTROL_SCHEMAS = {
  [WORKFLOW_MESSAGE_TYPES.test]: WorkflowTestMessageSchema,
  [WORKFLOW_MESSAGE_TYPES.changed]: WorkflowChangedMessageSchema,
  [QUEUE_TURN]: z.unknown(),
  // Any protocol: the camera triggers work the same for one this schema doesn't name yet.
  "streamwizard.ingest_stats": IngestStatsPayloadSchema.extend({ protocol: z.string() }),
  "streamwizard.ingest_session_ended": ingestSessionEndedPayloadSchema,
};

export type ControlEvent = ConsumerEventOf<typeof CONTROL_SCHEMAS>;

/** Parses one consumer frame. `event: null` is a frame of a type the engine doesn't handle. */
export function parseControlFrame(raw: string) {
  return parseConsumerFrame(raw, CONTROL_SCHEMAS);
}

/** The consumer socket's `types` filter: only these frames reach the engine. */
export const CONTROL_TYPES = Object.keys(CONTROL_SCHEMAS);
