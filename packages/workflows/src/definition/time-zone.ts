import { getStep } from "../catalog/registry";
import type { WorkflowDefinition } from "./schema";

/** The timezone in a node's schedule setting ("On a schedule"), if it has one. */
function scheduleTimeZone(node: WorkflowDefinition["nodes"][number]): string | undefined {
  for (const field of getStep(node.type)?.fields ?? []) {
    if (field.input !== "schedule") continue;
    const zone = (node.config[field.key] as { timeZone?: unknown } | undefined)?.timeZone;
    if (typeof zone === "string" && zone) return zone;
  }
  return undefined;
}

/**
 * The timezone a workflow's date, time and weekday go by: the one of the
 * schedule that starts it, so there is one setting and not two, else its own.
 * The schedule of another step only counts in a workflow saved before it had
 * its own.
 */
export function workflowTimeZone(def: WorkflowDefinition): string {
  const trigger = def.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  const own = (trigger && scheduleTimeZone(trigger)) ?? def.timeZone;
  if (own) return own;
  for (const node of def.nodes) {
    const zone = scheduleTimeZone(node);
    if (zone) return zone;
  }
  return "UTC";
}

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
