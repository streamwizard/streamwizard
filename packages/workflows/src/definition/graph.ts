import type { EdgeKind, WorkflowDefinition, WorkflowNode } from "./schema";

/** Graph helpers shared by the validator and the engine's executor. */

export function findNode(def: WorkflowDefinition, id: string): WorkflowNode | undefined {
  return def.nodes.find((node) => node.id === id);
}

/** The node an edge of this kind leads to, or null when the branch ends here. */
export function nextNodeId(def: WorkflowDefinition, fromId: string, kind: EdgeKind): string | null {
  return def.edges.find((edge) => edge.from === fromId && edge.kind === kind)?.to ?? null;
}

/** Steps count toward the plan limit: every node except the trigger and End. */
export function isCountedStep(node: WorkflowNode, triggerId: string | null): boolean {
  return node.id !== triggerId && node.type !== "flow.end";
}
