import { END_STEP } from "./graph";
import type { WorkflowDefinition } from "./schema";

/**
 * The step types that are more than a ready-made workflow came with, the trigger
 * included. Two chat messages don't fit in one. With any of these it becomes the
 * streamer's own workflow: `save_workflow_version` decides that by the same rule.
 */
export function addedTypes(def: WorkflowDefinition, cameWith: readonly string[]): string[] {
  const left = [...cameWith];
  return def.nodes.flatMap(({ type }) => {
    if (type === END_STEP) return [];
    const at = left.indexOf(type);
    if (at === -1) return [type];
    left.splice(at, 1);
    return [];
  });
}
