import { DISCORD_TEMPLATES } from "@repo/workflows/templates/discord-templates";
import { templateCards } from "@repo/workflows/templates/template";
import { WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { getStep } from "@repo/workflows/catalog/registry";
import { type ReadyMadeWorkflow, startType } from "./table";

/** The ready-made workflows for the window on the Workflows page, by name. */
export const listReadyMade = (): ReadyMadeWorkflow[] =>
  WORKFLOW_TEMPLATES.map((template) => {
    const trigger = template.build({ overlayItemId: null }).nodes.find(({ type }) => getStep(type)?.kind === "trigger");
    return { ...templateCards([template])[0]!, type: startType(trigger?.type ?? null), needsBot: DISCORD_TEMPLATES.includes(template) };
  }).sort((a, b) => a.name.localeCompare(b.name));
