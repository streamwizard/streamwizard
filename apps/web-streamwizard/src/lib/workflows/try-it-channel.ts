import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { usesOfStep } from "@repo/workflows/definition/usage";

/** The name the picked channel has among the test values. */
export const TEST_CHANNEL = "channel.id";

/**
 * Whether a test has to know in which Discord channel it happens: a step does
 * something with the channel of the command or the button. The streamer picks
 * it, because a test really posts there.
 */
export function testNeedsChannel(definition: WorkflowDefinition): boolean {
  const trigger = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  return trigger !== undefined && usesOfStep(definition, trigger.id).some((use) => use.path.startsWith("event.channel."));
}
