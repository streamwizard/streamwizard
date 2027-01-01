import { fitsTrigger, getStep, missingProduct, triggerNeeded } from "@repo/workflows/catalog/registry";
import type { StepDef, StepProvider } from "@repo/workflows/catalog/types";
import type { InsertPoint } from "@repo/workflows/definition/edit";
import { branchesOf } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/**
 * What the step sheet shows and where a step from it goes: the catalog's
 * steps grouped by provider and narrowed by the search box, and the slot a
 * click fills when no "+" was picked.
 */

const GROUP_LABELS: Partial<Record<StepProvider, string>> = {
  command: "Commands",
  quote: "Quotes",
  timer: "Timers",
  queue: "Viewer queue",
  button: "Phone buttons",
  twitch: "Twitch",
  discord: "Discord",
  // Overlay steps act on StreamWizard's own overlays; the list names the product, the category the part of it.
  overlay: "StreamWizard",
  obs: "Cloud OBS",
  camera: "Camera",
  phone: "My phone",
  // They last between runs and are shared with custom widgets (catalog/state.ts).
  state: "Saved values",
  flow: "Logic",
};

/** The name of the group a step is in. The one logic step that starts a workflow is the clock. */
export function groupLabel(step: StepDef): string {
  if (step.provider === "flow" && step.kind === "trigger") return "Time";
  return GROUP_LABELS[step.provider] ?? step.provider;
}

/** The sub-headings within a provider, in the order the list shows them. Unknown ones go last. */
const CATEGORY_ORDER = [
  "Community",
  "Chat",
  "Stream",
  "Moderation",
  "Polls and predictions",
  "Rewards",
  "Ads",
  "Schedule",
  "Viewers",
  "Look up",
  "Account",
  "Overlay",
  "For your channel",
  "For each viewer",
  "Checks and paths",
  "Timing",
  "Time",
];

function categoryRank(category: string | undefined): number {
  if (category === undefined) return -1;
  const index = CATEGORY_ORDER.indexOf(category);
  return index === -1 ? CATEGORY_ORDER.length : index;
}

/** One provider's steps, split by category ("Chat", "Moderation"); steps without one come first, under no heading. */
export type StepGroup = { provider: StepProvider; label: string; categories: { category: string | undefined; steps: StepDef[] }[] };

/** The steps one group per provider (Logic first, it fits every workflow; then catalog order), and within it one per category (CATEGORY_ORDER). */
export function groupSteps(steps: readonly StepDef[]): StepGroup[] {
  const groups = new Map<StepProvider, StepDef[]>();
  for (const step of steps) groups.set(step.provider, [...(groups.get(step.provider) ?? []), step]);
  const logicFirst = [...groups.entries()].sort(([a], [b]) => Number(b === "flow") - Number(a === "flow"));
  return logicFirst.map(([provider, group]) => {
    const byCategory = new Map<string | undefined, StepDef[]>();
    for (const step of group) byCategory.set(step.category, [...(byCategory.get(step.category) ?? []), step]);
    const categories = [...byCategory.entries()]
      .sort(([a], [b]) => categoryRank(a) - categoryRank(b))
      .map(([category, categorySteps]) => ({ category, steps: categorySteps }));
    return { provider, label: group[0] ? groupLabel(group[0]) : provider, categories };
  });
}

/** Steps whose name, description, group or category contain every word typed. */
export function filterSteps(steps: readonly StepDef[], query: string): StepDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...steps];
  return steps.filter((step) => {
    const text = `${step.label} ${step.help} ${groupLabel(step)} ${step.category ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Where a slot is, in words: "after Send chat message", "on Yes of Only if". */
export function slotLabel(def: WorkflowDefinition, at: InsertPoint): string {
  const node = def.nodes.find((n) => n.id === at.from);
  const step = node ? getStep(node.type) : undefined;
  const name = step?.kind === "trigger" ? "the start" : (node?.label ?? step?.label ?? "this step");
  if (!node || at.kind === "next") return `after ${name}`;
  const branch = branchesOf(node).find((b) => b.kind === at.kind);
  return `on ${branch?.label ?? "a branch"} of ${name}`;
}

/** Whether this account has the step: it is in the plan, and so is the product it needs. The lists leave out the rest. */
export function hasStep(step: StepDef, plan: { allowedStepTypes: readonly string[] | null; products: readonly string[] }): boolean {
  return (plan.allowedStepTypes?.includes(step.type) ?? true) && missingProduct(step, plan.products) === null;
}

/** What the list says under a step that needs another trigger than this workflow has, or null. */
export function stepNote(step: StepDef, def: WorkflowDefinition): string | null {
  const trigger = def.nodes.map((node) => getStep(node.type)).find((s) => s?.kind === "trigger");
  return step.kind !== "trigger" && trigger && !fitsTrigger(step, trigger) ? triggerNeeded(step) : null;
}
