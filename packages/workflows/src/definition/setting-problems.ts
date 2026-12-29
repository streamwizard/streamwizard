import type { z } from "zod";
import type { FieldDef, FieldInput, StepDef } from "../catalog/types";

/** One setting that isn't right: which one, and what to do about it in plain words. */
export type SettingProblem = { field?: string; message: string };

type Issue = z.core.$ZodIssue;

/** Zod's own English ("Too small: expected…"), against a message a schema wrote for the streamer. */
const ZOD_WORDS = /^(Invalid|Too small|Too big|Unrecognized|Expected|Required)/;

function limitProblem(issue: Issue, label: string): string | null {
  if (issue.code === "too_big") {
    if (issue.origin === "string") return `"${label}" is too long: ${issue.maximum} characters at most.`;
    if (issue.origin === "array") return `"${label}" has too many: ${issue.maximum} at most.`;
    return `"${label}" can be ${issue.maximum} at most.`;
  }
  if (issue.code === "too_small") {
    if (issue.origin === "string" && Number(issue.minimum) > 1) return `"${label}" is too short: at least ${issue.minimum} characters.`;
    if (issue.origin === "array" && Number(issue.minimum) > 1) return `"${label}" needs at least ${issue.minimum}.`;
    if (issue.origin !== "string" && issue.origin !== "array") return `"${label}" must be ${issue.minimum} or more.`;
  }
  return null;
}

const DISCORD_PICKS: ReadonlySet<FieldInput> = new Set(["discord_server", "discord_channel", "discord_forum", "discord_voice", "discord_tags", "discord_role", "discord_user", "discord_message", "discord_poll"]);

/** Settings picked from a list, so an empty one says "Pick something" and not "Fill in". */
function isPicked(field: FieldDef): boolean {
  const { input } = field;
  if (field.options || input === "user" || input === "reward" || input.startsWith("overlay_")) return true;
  return DISCORD_PICKS.has(input);
}

/** The value a zod issue is about, as stored. */
function valueAt(config: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Record<PropertyKey, unknown>)[key] : undefined), config);
}

function describe(issue: Issue, field: FieldDef | undefined, config: unknown): string {
  // A schema's own words ("Write a text or pick a picture.") already say what to do.
  if (!ZOD_WORDS.test(issue.message)) return issue.message;
  if (!field) return "A setting is missing or isn't right.";
  const value = valueAt(config, issue.path);
  const empty = value === undefined || value === null || (typeof value === "string" && value.trim() === "");
  if (field.input === "condition" || field.input === "paths") return `Add a check under "${field.label}".`;
  if (empty) return isPicked(field) ? `Pick something for "${field.label}".` : `Fill in "${field.label}".`;
  return limitProblem(issue, field.label) ?? `"${field.label}" isn't right. Check it.`;
}

/** What is wrong with a step's settings: the first problem of each one, in the order the panel shows them. */
export function settingProblems(step: StepDef, config: unknown, error: z.ZodError): SettingProblem[] {
  const problems = new Map<string, SettingProblem>();
  for (const issue of error.issues) {
    const key = typeof issue.path[0] === "string" ? issue.path[0] : "";
    if (problems.has(key)) continue;
    const field = step.fields.find((f) => f.key === key);
    problems.set(key, { ...(field ? { field: key } : {}), message: describe(issue, field, config) });
  }
  const place = (problem: SettingProblem) => step.fields.findIndex((f) => f.key === problem.field);
  return [...problems.values()].sort((a, b) => place(a) - place(b));
}
