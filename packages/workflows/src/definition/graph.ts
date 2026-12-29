import { getStep } from "../catalog/registry";
import type { StepBranch, StepDef } from "../catalog/types";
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
const WORKED_OR_NOT: readonly StepBranch[] = [
  { kind: "next", label: "It worked" },
  { kind: "failed", label: "It didn't work" },
];

type BranchingNode = Pick<WorkflowNode, "type" | "config" | "ifFails">;

/** Whether the streamer picks what happens when a step fails: the ones that do something outside the workflow, and don't have ways out of their own. */
export function canFail(step: StepDef | undefined): boolean {
  return step?.kind === "action" && step.provider !== "flow" && !step.branches;
}

/**
 * Every way out of a node, in canvas order: none for End, the step's own list
 * when it has one ("Choose a path", "Add a command"), Yes and No for "Only
 * if", `next` and `failed` for a step that goes another way when it doesn't
 * work, else `next`.
 */
export function branchesOf(node: BranchingNode): readonly StepBranch[] {
  if (node.type === END_STEP) return [];
  const step = getStep(node.type);
  if (step?.branches) return step.branches(node.config ?? {});
  if (node.ifFails === "other_way" && canFail(step)) return WORKED_OR_NOT;
  return step?.kind === "condition" ? YES_NO : NEXT;
}

/** Whether a node splits the flow: then every way out needs a step, if only End. */
export function isBranching(node: BranchingNode): boolean {
  return branchesOf(node).some((branch) => branch.kind !== "next");
}

/**
 * The branch that keeps what followed when a branching step is put in, or
 * removed: Otherwise for "Choose a path", Yes for "Only if", `next` for a
 * step that goes another way when it doesn't work.
 */
export function keptBranch(branches: readonly StepBranch[]): EdgeKind | undefined {
  return branches.find((branch) => branch.kind === "otherwise")?.kind ?? branches[0]?.kind;
}

/** The way on from an action that worked. */
export function workedWay(node: BranchingNode): EdgeKind {
  return keptBranch(branchesOf(node)) ?? "next";
}

/** Steps count toward the plan limit: every node except the trigger and End. */
export function isCountedStep(node: WorkflowNode, triggerId: string | null): boolean {
  return node.id !== triggerId && node.type !== END_STEP;
}

/** The step types in it, each once and sorted, without the trigger and End. Only types from the catalog. */
export function usedStepTypes(def: WorkflowDefinition): string[] {
  const types = def.nodes.map((node) => node.type).filter((type) => type !== END_STEP && (getStep(type)?.kind ?? "trigger") !== "trigger");
  return [...new Set(types)].sort();
}
