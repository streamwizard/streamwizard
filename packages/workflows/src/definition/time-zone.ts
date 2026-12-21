import { getStep } from "../catalog/registry";
import type { WorkflowDefinition } from "./schema";

/**
 * Puts a step that was just made in the streamer's own timezone: the catalog's
 * starting schedule can't know it and says UTC. Only for new steps. In a saved
 * one UTC is what the streamer picked.
 */
export function startInTimeZone(def: WorkflowDefinition, nodeId: string, timeZone: string): WorkflowDefinition {
  return {
    ...def,
    nodes: def.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const config = { ...node.config };
      for (const field of getStep(node.type)?.fields ?? []) {
        const schedule = config[field.key];
        if (field.input === "schedule" && schedule && typeof schedule === "object") config[field.key] = { ...schedule, timeZone };
      }
      return { ...node, config };
    }),
  };
}
