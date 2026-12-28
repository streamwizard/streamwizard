import { builtinOf } from "@repo/commands/builtins";
import { answerOf, CommandSchema, type CommandSettings, type StartedWorkflow } from "@repo/commands/schema";
import { templatePaths } from "@repo/workflows/variables/resolve";

/** A command as it is in the window: names and answer as typed. */
export type CommandDraft = Omit<CommandSettings, "names" | "answer"> & { name: string; otherNames: string; answer: string };

/** Picked in place of a workflow: one made along with the command, when it is saved. */
export const NEW_WORKFLOW = "00000000-0000-0000-0000-000000000000";

/** Where a problem shows. */
export type DraftField = "name" | "otherNames" | "answer" | "workflowId" | "platforms" | "counts" | "description" | "form";
export type DraftErrors = Partial<Record<DraftField, string>>;

const NEW_COMMAND: CommandSettings = CommandSchema.parse({ names: ["new"], answer: "new" });

export function newDraft(): CommandDraft {
  return { ...toDraft(NEW_COMMAND), name: "", answer: "" };
}

export function toDraft(command: CommandSettings, workflow: StartedWorkflow | null = null): CommandDraft {
  const [name = "", ...others] = command.names;
  // One that something else starts now can't stay picked.
  const workflowId = workflow?.state === "other_trigger" ? null : command.workflowId;
  return { ...command, workflowId, name, otherNames: others.join(", "), answer: answerOf(command) };
}

/** Its own answer. Null when a default command says what it always says, and when it starts a workflow. */
function answerFrom({ builtin: id, answer, startsWorkflow }: CommandDraft): string | null {
  if (startsWorkflow) return null;
  const builtin = builtinOf(id);
  if (builtin?.fixedAnswer) return null;
  return builtin?.answer && answer.trim() === builtin.answer ? null : answer;
}

function fieldOf([first, index]: PropertyKey[]): DraftField {
  if (first === "names") return index === 0 ? "name" : "otherNames";
  if (first === "onTwitch" || first === "onDiscord") return "platforms";
  return first === "answer" || first === "workflowId" || first === "counts" || first === "description" ? first : "form";
}

/** The command to save, or what is wrong with each field. */
export function fromDraft(draft: CommandDraft): { command: CommandSettings; errors: null } | { command: null; errors: DraftErrors } {
  const { name, otherNames, twitchWho, ...rest } = draft;
  const parsed = CommandSchema.safeParse({
    ...rest,
    names: [name, ...otherNames.split(/[\s,]+/).filter(Boolean)],
    answer: answerFrom(draft),
    // One that starts a workflow is on when that is.
    enabled: draft.startsWorkflow || draft.enabled,
    // Kept in the window, for somebody who switches back.
    workflowId: draft.startsWorkflow ? draft.workflowId : null,
    // Nobody ticked is only the streamer.
    twitchWho: twitchWho.roles.length > 0 ? twitchWho : { ...twitchWho, roles: ["broadcaster"] },
  });
  if (parsed.success) return { command: parsed.data, errors: null };
  const errors: DraftErrors = {};
  for (const { path, message } of parsed.error.issues) errors[fieldOf(path)] ??= message;
  return { command: null, errors };
}

/** The answer with the number it counts at the end. Null when it doesn't count, says the number already, or gives no answer. */
export function answerWithCount({ builtin, answer, counts, startsWorkflow }: CommandDraft): string | null {
  if (!counts || startsWorkflow || builtinOf(builtin)?.fixedAnswer) return null;
  const path = `${counts.scope === "viewer" ? "viewer" : "state"}.${counts.key}`;
  return templatePaths(answer).includes(path) ? null : `${answer.trimEnd()} {{ ${path} }}`.trimStart();
}

/** Whether a default command works as it is, or first needs the streamer's own text (!socials). */
export const worksAsIs = (command: CommandSettings): boolean => CommandSchema.safeParse({ ...command, enabled: true }).success;

