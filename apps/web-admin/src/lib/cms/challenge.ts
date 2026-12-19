import type { z } from "zod";
import type { ChallengeReadme } from "@repo/cms";
import { categoryGroups } from "./challenge-rows";

// Helpers for the challenge blocks in the body editor (download, quick start,
// commands, settings). Pure: the node views and their tests use them.

export type FieldCheck<T> = { ok: true; value: T } | { ok: false; error: string };

/** One field through its schema: the cleaned value, or the first message to show. */
export function checkField<T>(schema: z.ZodType<T>, input: unknown): FieldCheck<T> {
  const result = schema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: result.error.issues[0]?.message ?? "That doesn't look right." };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Which list of a README a commands or settings block holds. */
export type ReferenceKind = keyof ChallengeReadme;

/** "9 commands." or "24 settings in 7 groups." Null when the README has none of that kind. */
export function referenceSummary(kind: ReferenceKind, readme: ChallengeReadme): string | null {
  if (kind === "commands") {
    return readme.commands.length > 0 ? `${count(readme.commands.length, "command", "commands")}.` : null;
  }
  if (readme.settings.length === 0) return null;
  const groups = categoryGroups(readme.settings).length;
  return `${count(readme.settings.length, "setting", "settings")} in ${count(groups, "group", "groups")}.`;
}
