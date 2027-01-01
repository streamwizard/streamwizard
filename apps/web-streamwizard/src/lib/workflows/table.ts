import type { WorkflowListItem } from "@repo/supabase/queries/workflows/manage";
import { commandUsed } from "@repo/workflows/catalog/command";
import { getStep } from "@repo/workflows/catalog/registry";
import type { StepProvider } from "@repo/workflows/catalog/types";
import { stepSummary } from "@/components/workflows/step-summary";
import { type Sort as SortBy, sortRows } from "@/lib/sort-rows";
import type { ShareStatus } from "./share-status";
import { groupLabel } from "./step-sheet";

// The table on the Workflows page: what is in a row, and how it is searched, filtered and sorted.

/** `command`: what people type to start it, when that is a command of the Commands page. */
export type ListedWorkflow = WorkflowListItem & { command: string | null };

/** One of them, where the list of steps has the name of the group. */
const ONE: Partial<Record<StepProvider, string>> = { command: "Command", quote: "Quote", timer: "Timer", button: "Phone button" };

/** Where a workflow starts, in the words of the Type column: "Twitch", "Command". Null when nothing starts it yet. */
export function startType(triggerType: string | null): string | null {
  const step = triggerType ? getStep(triggerType) : undefined;
  return step ? (ONE[step.provider] ?? groupLabel(step)) : null;
}

const startsWithCommand = ({ triggerType }: ListedWorkflow): boolean => triggerType === commandUsed.type;

export function startText(workflow: ListedWorkflow): string {
  if (startsWithCommand(workflow)) return workflow.command ? `When someone types ${workflow.command}` : "It has no command yet. Add one on the Commands page.";
  return workflow.triggerType ? stepSummary(workflow.triggerType, workflow.triggerConfig) : "Pick what starts it";
}

export const isOffByPlan = ({ offByPlan, enabled }: ListedWorkflow): boolean => offByPlan && !enabled;

const hasNoStart = (workflow: ListedWorkflow): boolean => workflow.triggerType === null || (startsWithCommand(workflow) && !workflow.command);

const needsYou = (workflow: ListedWorkflow): boolean => isOffByPlan(workflow) || workflow.lastRun?.status === "failed" || hasNoStart(workflow);

export type SortColumn = "name" | "type" | "lastRun" | "status";
export type Sort = SortBy<SortColumn>;

export const BY_NAME: Sort = { by: "name", isReversed: false };

function valueOf(workflow: ListedWorkflow, by: SortColumn): string | number | null {
  if (by === "name") return workflow.name;
  if (by === "type") return startType(workflow.triggerType);
  if (by === "lastRun") return workflow.lastRun && -Date.parse(workflow.lastRun.startedAt);
  return Number(!workflow.enabled);
}

/** The rows by one column: names from A to Z, the newest run first, on before off. */
export const sortWorkflows = (workflows: readonly ListedWorkflow[], { by, isReversed }: Sort): ListedWorkflow[] =>
  sortRows(workflows, { isReversed, valueOf: (workflow) => valueOf(workflow, by), nameOf: ({ name }) => name, needsYou });

/** Every type that is in the list once, for the filter. */
export const typesIn = (types: readonly (string | null)[]): string[] => [...new Set(types.filter((type) => type !== null))].sort((a, b) => a.localeCompare(b));

const hasWords = (text: string, search: string): boolean => search.toLowerCase().split(/\s+/).every((word) => text.toLowerCase().includes(word));

/** What fits the filter, and has every word that was typed. `type` null: all of them. */
export const findWorkflows = (workflows: readonly ListedWorkflow[], search: string, type: string | null): ListedWorkflow[] =>
  workflows.filter((workflow) => (type === null || startType(workflow.triggerType) === type) && hasWords(`${workflow.name} ${startText(workflow)}`, search));

export type ReadyMadeWorkflow = { slug: string; name: string; description: string; icon: string; needsDiscordChannel?: boolean; type: string | null; needsBot: boolean };

export const findReadyMade = (workflows: readonly ReadyMadeWorkflow[], search: string, type: string | null): ReadyMadeWorkflow[] =>
  workflows.filter((workflow) => (type === null || workflow.type === type) && hasWords(`${workflow.name} ${workflow.description}`, search));

/** What is lost with these, for the question before they go. */
export function deleteText(workflows: readonly ListedWorkflow[], sharing: Record<string, ShareStatus | null>): string {
  const isOne = workflows.length === 1;
  const isShared = workflows.some(({ id }) => sharing[id] && sharing[id] !== "refused");
  const parts = [isOne ? "It stops right away, and its history goes with it." : "They stop right away, and their history goes with them."];
  if (isShared) parts.push(isOne ? "It also leaves the library. Copies others made keep working." : "The ones you shared also leave the library. Copies others made keep working.");
  if (workflows.some(({ command }) => command)) parts.push(isOne ? "Its command goes too." : "Commands that start them go too.");
  if (workflows.some(({ isReadyMade }) => isReadyMade)) parts.push(isOne ? "You can add it again on the Commands page." : "You can add ready-made commands again on the Commands page.");
  parts.push("This can't be undone.");
  return parts.join(" ");
}
