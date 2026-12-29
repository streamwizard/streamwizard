import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { usesOfStep } from "@repo/workflows/definition/usage";

/** The name the picked channel has among the test values. */
export const TEST_CHANNEL = "channel.id";

function usesOfTrigger(definition: WorkflowDefinition): string[] {
  const trigger = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  return trigger ? usesOfStep(definition, trigger.id).map((use) => use.path) : [];
}

/**
 * Whether a test has to know in which Discord channel it happens: a step does
 * something with the channel of the command or the button. The streamer picks
 * it, because a test really posts there.
 */
export function testNeedsChannel(definition: WorkflowDefinition): boolean {
  return usesOfTrigger(definition).some((path) => path.startsWith("event.channel."));
}

/** Whether a test has to ask Discord for the streamer's own roles: a step checks them or names them. */
export function testNeedsRoles(definition: WorkflowDefinition): boolean {
  return usesOfTrigger(definition).includes("event.member.roles");
}
