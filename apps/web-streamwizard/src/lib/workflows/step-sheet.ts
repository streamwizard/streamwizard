import { getStep } from "@repo/workflows/catalog/registry";
import type { StepDef, StepProvider } from "@repo/workflows/catalog/types";
import type { InsertPoint } from "@repo/workflows/definition/edit";
import { branchesOf, isBranching } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/**
 * What the step sheet shows and where a step from it goes: the catalog's
 * steps grouped by provider and narrowed by the search box, and the slot a
 * click fills when no "+" was picked.
 */

const GROUP_LABELS: Partial<Record<StepProvider, string>> = {
  twitch: "Twitch",
  overlay: "Overlay",
  flow: "Flow",
};

/** The steps in the catalog's order, one group per provider. */
export function groupSteps(steps: readonly StepDef[]): [string, StepDef[]][] {
  const groups = new Map<string, StepDef[]>();
  for (const step of steps) {
    const label = GROUP_LABELS[step.provider] ?? step.provider;
    groups.set(label, [...(groups.get(label) ?? []), step]);
  }
  return [...groups.entries()];
}

/** Steps whose name, description or group contain every word typed. */
export function filterSteps(steps: readonly StepDef[], query: string): StepDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...steps];
  return steps.filter((step) => {
    const text = `${step.label} ${step.help} ${GROUP_LABELS[step.provider] ?? step.provider}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Where a step goes when no "+" was picked: at the end of the main line,
 * following the trigger's way on until it stops. Before an End, so the step
 * still runs. Null when the line splits (which branch is the user's call) or
 * there's no trigger yet.
 */
export function endOfMainPath(def: WorkflowDefinition): InsertPoint | null {
  let current = def.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (isBranching(current)) return null;
    const from = current.id;
    const edge = def.edges.find((e) => e.from === from && e.kind === "next");
    if (!edge) return { from, kind: "next" };
    const next = def.nodes.find((node) => node.id === edge.to);
    if (!next || next.type === "flow.end") return { from, kind: "next" };
    current = next;
  }
  return null;
}

/** Where a slot is, in words: "after Send chat message", "on Yes of Only if". */
export function slotLabel(def: WorkflowDefinition, at: InsertPoint): string {
  const node = def.nodes.find((n) => n.id === at.from);
  const step = node ? getStep(node.type) : undefined;
  const name = step?.kind === "trigger" ? "the start" : (step?.label ?? "this step");
  if (!node || at.kind === "next") return `after ${name}`;
  const branch = branchesOf(node).find((b) => b.kind === at.kind);
  return `on ${branch?.label ?? "a branch"} of ${name}`;
}
