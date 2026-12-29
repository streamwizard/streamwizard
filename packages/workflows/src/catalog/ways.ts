import { pathEdgeKind } from "../definition/schema";
import type { StepBranch } from "./types";

/** The ways out of a step by its outcome ("done", "missing"): the first is the one where it worked. */
export function ways(labels: Record<string, string>): () => readonly StepBranch[] {
  const list: readonly StepBranch[] = Object.entries(labels).map(([outcome, label]) => ({ kind: pathEdgeKind(outcome), label }));
  return () => list;
}
