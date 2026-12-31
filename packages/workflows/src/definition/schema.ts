import { z } from "zod";
import { isTimeZone } from "../schedule/schedule";

/**
 * The stored definition: a small graph. Nodes hold a step type and its config;
 * edges are labelled by the way out they take (EdgeKind below).
 * The React Flow canvas, positions and layout are computed from this, never
 * stored.
 */

export const DEFINITION_SCHEMA_VERSION = 1 as const;

/** Hard ceiling for any plan; the plan's own step limit is checked in validate. */
export const MAX_DEFINITION_NODES = 100;

export const NodeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/** Longest name a streamer can give a step. */
export const STEP_LABEL_MAX = 40;

export const WorkflowNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.string().min(1).max(80),
  config: z.record(z.string().max(60), z.unknown()).default({}),
  /** The streamer's own name for the step ("Greet raider"); the card and value lists use it. */
  label: z.string().trim().min(1).max(STEP_LABEL_MAX).optional(),
  /** What a failure of this step does to the run: "go_on" takes the next step, "other_way" the step's `failed` way out. Unset stops the run. */
  ifFails: z.enum(["go_on", "other_way"]).optional(),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

/** A "Choose a path" path id: short, stable while the path is renamed or moved. */
export const PATH_ID_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;

/**
 * The way out of a step an edge takes: `next` (actions, trigger), `yes` /
 * `no` ("Only if"), `path:<id>` and `otherwise` ("Choose a path"), `failed`
 * (a step that goes another way when it doesn't work).
 */
export type EdgeKind = "next" | "yes" | "no" | "otherwise" | "failed" | `path:${string}`;

export function isEdgeKind(value: unknown): value is EdgeKind {
  if (value === "next" || value === "yes" || value === "no" || value === "otherwise" || value === "failed") return true;
  return typeof value === "string" && value.startsWith("path:") && PATH_ID_PATTERN.test(value.slice(5));
}

export const EdgeKindSchema = z.custom<EdgeKind>(isEdgeKind, { message: "Unknown connection type" });

export function pathEdgeKind(pathId: string): EdgeKind {
  return `path:${pathId}`;
}

export const WorkflowEdgeSchema = z.object({
  from: NodeIdSchema,
  to: NodeIdSchema,
  kind: EdgeKindSchema,
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowDefinitionSchema = z.object({
  schemaVersion: z.literal(DEFINITION_SCHEMA_VERSION),
  /** What its date, time and weekday values go by (time-zone.ts `workflowTimeZone`). Unset is a workflow from before it had one. */
  timeZone: z.string().min(1).max(64).refine(isTimeZone).optional(),
  nodes: z.array(WorkflowNodeSchema).min(1).max(MAX_DEFINITION_NODES),
  edges: z.array(WorkflowEdgeSchema).max(MAX_DEFINITION_NODES * 2),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;
