import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { eventActor, eventMember, eventPerson } from "@repo/workflows/events/person";
import { BUTTON_EVENT } from "@repo/workflows/waits/waits";

/** A setting on the screen: its step, its key and what is picked, with the step's other settings. */
interface ShownSetting {
  stepType: string;
  field: string;
  value: unknown;
  config: Record<string, unknown>;
}

/** What a setting's choice really does in this workflow, when that isn't what it says. */
export function fieldNote(definition: WorkflowDefinition, { stepType, field, value, config }: ShownSetting): string | null {
  if (stepType !== "flow.wait_for" || field !== "who" || value !== "same") return null;
  const trigger = definition.nodes.map((node) => getStep(node.type)).find((step) => step?.kind === "trigger");
  if (trigger?.kind !== "trigger") return null;
  if (!eventActor(trigger.sample)) return `"${trigger.label}" has no person, so this waits for anyone.`;

  const inDiscord = config.event === BUTTON_EVENT;
  if (inDiscord ? eventMember(trigger.sample) : eventPerson(trigger.sample)) return null;
  const [from, to] = inDiscord ? ["Twitch", "Discord"] : ["Discord", "Twitch"];
  return `Coming from ${from} and waiting ${inDiscord ? "in" : "on"} ${to}? They need to have connected their accounts. If they haven't, this goes on as "Time ran out".`;
}
