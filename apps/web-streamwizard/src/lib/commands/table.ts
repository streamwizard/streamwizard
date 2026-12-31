import type { CommandWorkflow } from "@repo/supabase/queries/commands/chat-commands";
import type { AddedCommand, CommandsPageData } from "@/server/commands/load";
import type { WorkflowCommand } from "@/server/commands/names";
import { type CommandType, commandType, shownName, typedName } from "./describe";

export type CommandFilter = "all" | "messages" | "workflows" | "ready-made";

/** A row of the Commands table: a command, a workflow with the command in its own trigger, one that has no command yet, or a command that can't be read any more. */
export type TableEntry =
  | { kind: "command"; key: string; name: string; item: AddedCommand }
  | { kind: "workflow"; key: string; name: string; workflow: WorkflowCommand }
  | { kind: "unnamed"; key: string; name: string; workflow: CommandWorkflow }
  | { kind: "broken"; key: string; name: string; id: string };

const isReadyMade = ({ command, readyMade }: AddedCommand) => command.builtin !== null || readyMade !== null;

/** Everything in one list by name, with what needs the streamer on top. */
export function tableEntries({ added, workflows, broken, unnamed }: Pick<CommandsPageData, "added" | "workflows" | "broken" | "unnamed">): TableEntry[] {
  const entries: TableEntry[] = [
    ...added.map((item) => ({ kind: "command" as const, key: item.id ?? shownName(item.command), name: shownName(item.command), item })),
    ...workflows.map((workflow) => ({
      kind: "workflow" as const,
      key: `${workflow.workflowId}-${workflow.platform}`,
      name: `${workflow.platform === "discord" ? "/" : "!"}${workflow.name}`,
      workflow,
    })),
  ];
  entries.sort((a, b) => a.name.slice(1).localeCompare(b.name.slice(1)));
  return [
    ...broken.map(({ id, name }) => ({ kind: "broken" as const, key: id, name: `!${name}`, id })),
    ...unnamed.map((workflow) => ({ kind: "unnamed" as const, key: workflow.id, name: "No command yet", workflow })),
    ...entries,
  ];
}

/** Every name that is in use, as it is shown. A ready-made command can't get one of these. */
export const takenNames = (entries: readonly TableEntry[]): ReadonlySet<string> =>
  new Set(
    entries.flatMap((entry) => {
      if (entry.kind === "command") return entry.item.command.names.map((name) => `!${name}`);
      // One that is off doesn't keep its name from a command.
      return entry.kind === "broken" || (entry.kind === "workflow" && entry.workflow.enabled) ? [entry.name] : [];
    }),
  );

/** What a row is, in the words of its column. Null for one that can't be read. */
export function entryType(entry: TableEntry): CommandType | null {
  if (entry.kind === "broken") return null;
  return entry.kind === "command" ? commandType(entry.item.command) : "Workflow";
}

function fits(entry: TableEntry, filter: CommandFilter): boolean {
  if (filter === "all") return true;
  if (filter === "ready-made") return entry.kind === "command" && isReadyMade(entry.item);
  return entryType(entry) === (filter === "workflows" ? "Workflow" : "Message");
}

function words(entry: TableEntry): string {
  if (entry.kind === "broken") return entry.name;
  if (entry.kind === "unnamed") return entry.workflow.name;
  if (entry.kind === "workflow") return `${entry.name} ${entry.workflow.workflowName}`;
  const { command, workflow, readyMade } = entry.item;
  return [...command.names, command.answer, workflow?.name, readyMade?.description].filter(Boolean).join(" ");
}

/** The rows that fit the filter and have what was typed in their name, their text or their workflow. */
export function findEntries(entries: readonly TableEntry[], search: string, filter: CommandFilter): TableEntry[] {
  const typed = typedName(search);
  return entries.filter((entry) => fits(entry, filter) && words(entry).toLowerCase().includes(typed));
}

export type RemovableEntry = Exclude<TableEntry, { kind: "workflow" | "unnamed" }>;

/** Whether it can be ticked to remove it. A workflow is deleted on its own page. */
export const isRemovable = (entry: TableEntry): entry is RemovableEntry => entry.kind === "broken" || (entry.kind === "command" && entry.item.id !== null);

export const removeId = (entry: RemovableEntry): string => (entry.kind === "broken" ? entry.id : (entry.item.id ?? ""));

/** What is lost with these, for the question before they go. */
export function removeText(entries: readonly RemovableEntry[]): string {
  const items = entries.flatMap((entry) => (entry.kind === "command" ? [entry.item] : []));
  const parts = ["They stop working, and you can't undo this."];
  if (items.some(isReadyMade)) parts.push("You can add the ready-made ones again, without your changes.");
  if (items.some((item) => !isReadyMade(item) && item.command.startsWorkflow)) parts.push("The workflows you made stay, without a command.");
  return parts.join(" ");
}
