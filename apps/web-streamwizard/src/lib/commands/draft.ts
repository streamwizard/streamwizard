import { builtinOf } from "@repo/commands/builtins";
import { answerOf, CommandNameSchema, CommandSchema, type CommandSettings, type StartedWorkflow } from "@repo/commands/schema";
import { templatePaths } from "@repo/workflows/variables/resolve";
import { typedName } from "./describe";

/** A command as it is in the window: name and answer as typed. `newAlias` is what is in the box and not in the list yet. */
export type CommandDraft = Omit<CommandSettings, "names" | "answer"> & { name: string; aliases: string[]; newAlias: string; answer: string };

/** Picked in place of a workflow: one made along with the command, when it is saved. */
export const NEW_WORKFLOW = "00000000-0000-0000-0000-000000000000";

/** Where a problem shows. */
export type DraftField = "name" | "aliases" | "answer" | "workflowId" | "platforms" | "counts" | "description" | "form";
export type DraftErrors = Partial<Record<DraftField, string>>;

const NEW_COMMAND: CommandSettings = CommandSchema.parse({ names: ["new"], answer: "new" });

export function newDraft(): CommandDraft {
  return { ...toDraft(NEW_COMMAND), name: "", answer: "" };
}

export function toDraft(command: CommandSettings, workflow: StartedWorkflow | null = null): CommandDraft {
  const [name = "", ...aliases] = command.names;
  // One that something else starts now can't stay picked.
  const workflowId = workflow?.state === "other_trigger" ? null : command.workflowId;
  return { ...command, workflowId, name, aliases, newAlias: "", answer: answerOf(command) };
}

/** Its own answer. Null when a default command says what it always says, and when it starts a workflow. */
function answerFrom({ builtin: id, answer, startsWorkflow }: CommandDraft): string | null {
  if (startsWorkflow) return null;
  const builtin = builtinOf(id);
  if (builtin?.fixedAnswer) return null;
  return builtin?.answer && answer.trim() === builtin.answer ? null : answer;
}

function fieldOf([first, index]: PropertyKey[]): DraftField {
  if (first === "names") return index === 0 ? "name" : "aliases";
  if (first === "onTwitch" || first === "onDiscord") return "platforms";
  return first === "answer" || first === "workflowId" || first === "counts" || first === "description" ? first : "form";
}

/** With what is still in the box in the list. More than one at once (pasted) is fine too. */
export function withTypedAlias(draft: CommandDraft): CommandDraft {
  const typed = draft.newAlias.split(/[\s,]+/).filter(Boolean).map(typedName);
  return typed.length === 0 ? draft : { ...draft, aliases: [...draft.aliases, ...typed], newAlias: "" };
}

/** Puts what is in the box in the list, or says why it can't. */
export function addAlias(draft: CommandDraft): { draft: CommandDraft; error: null } | { draft: null; error: string } {
  const next = withTypedAlias(draft);
  // The name has its own box, and its own message when it is wrong.
  const name = CommandNameSchema.safeParse(next.name);
  const { error } = CommandSchema.shape.names.safeParse([...(name.success ? [name.data] : []), ...next.aliases]);
  return error ? { draft: null, error: error.issues[0]?.message ?? "Pick another name." } : { draft: next, error: null };
}

/** The command to save, or what is wrong with each field. */
export function fromDraft(draft: CommandDraft): { command: CommandSettings; errors: null } | { command: null; errors: DraftErrors } {
  const { name, aliases, twitchWho, ...rest } = withTypedAlias(draft);
  const parsed = CommandSchema.safeParse({
    ...rest,
    names: [name, ...aliases],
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

