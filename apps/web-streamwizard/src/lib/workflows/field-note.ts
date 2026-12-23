import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { eventPerson } from "@repo/workflows/events/person";

/** What a setting's choice really does in this workflow, when that isn't what it says. */
export function fieldNote(definition: WorkflowDefinition, stepType: string, field: string, value: unknown): string | null {
  if (stepType !== "flow.wait_for" || field !== "who" || value !== "same") return null;
  const trigger = definition.nodes.map((node) => getStep(node.type)).find((step) => step?.kind === "trigger");
  if (trigger?.kind !== "trigger" || eventPerson(trigger.sample)) return null;
  return `"${trigger.label}" has no person, so this waits for anyone.`;
}
