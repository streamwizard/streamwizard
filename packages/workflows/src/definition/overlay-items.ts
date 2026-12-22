import { getStep } from "../catalog/registry";
import type { WorkflowDefinition } from "./schema";

/** The overlay items a workflow's steps play in or change, each once. Saved next to it, so the overlay editor can warn. */
export function usedOverlayItems(def: WorkflowDefinition): string[] {
  const ids = def.nodes.flatMap((node) => {
    const step = getStep(node.type);
    const keys = step?.kind === "action" ? (step.overlayItemKeys ?? []) : [];
    return keys.map((key) => node.config[key]).filter((id): id is string => typeof id === "string" && id !== "");
  });
  return [...new Set(ids)];
}
