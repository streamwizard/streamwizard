import { getStep } from "../catalog/registry";
import type { StepBranch } from "../catalog/types";
import type { EdgeKind, WorkflowDefinition, WorkflowNode } from "./schema";

/** Graph helpers shared by the validator, the builder's edits and the engine's executor. */

export const END_STEP = "flow.end";

export function findNode(def: WorkflowDefinition, id: string): WorkflowNode | undefined {
  return def.nodes.find((node) => node.id === id);
}

/** The node an edge of this kind leads to, or null when the branch ends here. */
export function nextNodeId(def: WorkflowDefinition, fromId: string, kind: EdgeKind): string | null {
  return def.edges.find((edge) => edge.from === fromId && edge.kind === kind)?.to ?? null;
}

const NEXT: readonly StepBranch[] = [{ kind: "next", label: null }];
const YES_NO: readonly StepBranch[] = [
  { kind: "yes", label: "Yes" },
  { kind: "no", label: "No" },
];

/**
 * Every way out of a node, in canvas order: none for End, the step's own list
 * when it branches by its settings ("Choose a path"), Yes and No for "Only
 * if", else `next`.
 */
export function branchesOf(node: Pick<WorkflowNode, "type" | "config">): readonly StepBranch[] {
  if (node.type === END_STEP) return [];
  const step = getStep(node.type);
  if (step?.branches) return step.branches(node.config ?? {});
  return step?.kind === "condition" ? YES_NO : NEXT;
}

/** Whether a node splits the flow: then every way out needs a step, if only End. */
export function isBranching(node: Pick<WorkflowNode, "type" | "config">): boolean {
  return branchesOf(node).some((branch) => branch.kind !== "next");
}

/**
 * The branch that keeps what followed when a branching step is put in, or
 * removed: Otherwise for "Choose a path", Yes for "Only if".
 */
export function keptBranch(branches: readonly StepBranch[]): EdgeKind | undefined {
  return branches.find((branch) => branch.kind === "otherwise")?.kind ?? branches[0]?.kind;
}

/** Steps count toward the plan limit: every node except the trigger and End. */
export function isCountedStep(node: WorkflowNode, triggerId: string | null): boolean {
  return node.id !== triggerId && node.type !== END_STEP;
}
