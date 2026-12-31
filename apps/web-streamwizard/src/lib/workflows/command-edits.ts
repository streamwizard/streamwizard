import type { CommandSettings } from "@repo/commands/schema";
import { commandUsed } from "@repo/workflows/catalog/command";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { type CommandDraft, newDraft, toDraft } from "@/lib/commands/draft";

/** A command as the editor has it: how it was last saved, and how it is now. `id` null is one that isn't made yet, and `updatedAt` is when it was last saved. */
export type CommandEdit = { id: string | null; updatedAt: string | null; start: CommandDraft; draft: CommandDraft };

/** The commands somebody changed in the editor, by id. */
export type CommandEdits = Record<string, CommandEdit>;

/** The key of the command that isn't made yet. */
export const NEW_COMMAND_KEY = "new";

const isChanged = ({ start, draft }: CommandEdit) => JSON.stringify(start) !== JSON.stringify(draft);

export function savedEdit(id: string, command: CommandSettings, updatedAt: string | null): CommandEdit {
  const start = toDraft(command);
  return { id, updatedAt, start, draft: start };
}

export function newEdit(workflowId: string): CommandEdit {
  const start = { ...newDraft(), startsWorkflow: true, workflowId };
  return { id: null, updatedAt: null, start, draft: start };
}

/** What Save still has to save. Nothing while something else starts the workflow. */
export function unsavedCommands({ definition, commandEdits }: { definition: WorkflowDefinition; commandEdits: CommandEdits }): [key: string, edit: CommandEdit][] {
  if (!definition.nodes.some(({ type }) => type === commandUsed.type)) return [];
  return Object.entries(commandEdits).filter(([, edit]) => isChanged(edit));
}

export const without = <T>(byCommand: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(byCommand).filter(([name]) => name !== key));
