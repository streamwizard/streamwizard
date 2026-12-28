import { builtinOf } from "@repo/commands/builtins";
import { answerOf, CommandSchema, type CommandSettings } from "@repo/commands/schema";
import { templatePaths } from "@repo/workflows/variables/resolve";

/** A command as it is in the window: names and answer as typed. */
export type CommandDraft = Omit<CommandSettings, "names" | "answer"> & { name: string; otherNames: string; answer: string };

/** Where a problem shows. */
export type DraftField = "name" | "otherNames" | "answer" | "platforms" | "counts" | "description" | "form";
export type DraftErrors = Partial<Record<DraftField, string>>;

const NEW_COMMAND: CommandSettings = CommandSchema.parse({ names: ["new"], answer: "new" });

export function newDraft(): CommandDraft {
  return { ...toDraft(NEW_COMMAND), name: "", answer: "" };
}

export function toDraft(command: CommandSettings): CommandDraft {
  const [name = "", ...others] = command.names;
  return { ...command, name, otherNames: others.join(", "), answer: answerOf(command) };
}

/** Its own answer, or null when a default command says what it always says. */
function answerFrom({ builtin: id, answer }: CommandDraft): string | null {
  const builtin = builtinOf(id);
  if (builtin?.fixedAnswer) return null;
  return builtin?.answer && answer.trim() === builtin.answer ? null : answer;
}

function fieldOf([first, index]: PropertyKey[]): DraftField {
  if (first === "names") return index === 0 ? "name" : "otherNames";
  if (first === "onTwitch" || first === "onDiscord") return "platforms";
  return first === "answer" || first === "counts" || first === "description" ? first : "form";
}

/** The command to save, or what is wrong with each field. */
export function fromDraft(draft: CommandDraft): { command: CommandSettings; errors: null } | { command: null; errors: DraftErrors } {
  const { name, otherNames, twitchWho, ...rest } = draft;
  const parsed = CommandSchema.safeParse({
    ...rest,
    names: [name, ...otherNames.split(/[\s,]+/).filter(Boolean)],
    answer: answerFrom(draft),
    // Nobody ticked is only the streamer.
    twitchWho: twitchWho.roles.length > 0 ? twitchWho : { ...twitchWho, roles: ["broadcaster"] },
  });
  if (parsed.success) return { command: parsed.data, errors: null };
  const errors: DraftErrors = {};
  for (const { path, message } of parsed.error.issues) errors[fieldOf(path)] ??= message;
  return { command: null, errors };
}

/** The answer with the number it counts at the end. Null when it doesn't count, or says the number already. */
export function answerWithCount({ builtin, answer, counts }: CommandDraft): string | null {
  if (!counts || builtinOf(builtin)?.fixedAnswer) return null;
  const path = `${counts.scope === "viewer" ? "viewer" : "state"}.${counts.key}`;
  return templatePaths(answer).includes(path) ? null : `${answer.trimEnd()} {{ ${path} }}`.trimStart();
}

/** Whether a default command works as it is, or first needs the streamer's own text (!socials). */
export const worksAsIs = (command: CommandSettings): boolean => CommandSchema.safeParse({ ...command, enabled: true }).success;

