import { z } from "zod";

/**
 * The stored definition: a small graph. Nodes hold a step type and its config;
 * edges are labelled `next` (actions, trigger), `yes` / `no` (conditions).
 * The React Flow canvas, positions and layout are computed from this, never
 * stored.
 */

export const DEFINITION_SCHEMA_VERSION = 1 as const;

/** Hard ceiling for any plan; the plan's own step limit is checked in validate. */
export const MAX_DEFINITION_NODES = 100;

export const NodeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

export const WorkflowNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.string().min(1).max(80),
  config: z.record(z.string().max(60), z.unknown()).default({}),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const EdgeKindSchema = z.enum(["next", "yes", "no"]);
export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const WorkflowEdgeSchema = z.object({
  from: NodeIdSchema,
  to: NodeIdSchema,
  kind: EdgeKindSchema,
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowDefinitionSchema = z.object({
  schemaVersion: z.literal(DEFINITION_SCHEMA_VERSION),
  nodes: z.array(WorkflowNodeSchema).min(1).max(MAX_DEFINITION_NODES),
  edges: z.array(WorkflowEdgeSchema).max(MAX_DEFINITION_NODES * 2),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;
