import {
  MAX_CHALLENGE_COMMANDS,
  MAX_CHALLENGE_SETTINGS,
  MAX_QUICK_START_STEPS,
  type ChallengeCommand,
  type ChallengeSetting,
  type ChallengeStep,
} from "@repo/cms";

// Editing the rows of a quick start, commands or settings block. Pure: a node
// view calls these and hands the result to updateAttributes, so every change
// is one editor transaction (undo and autosave work as usual). Rows here are
// drafts: half-typed values stay in the block until sanitizeDoc drops what
// isn't valid on save, and the warnings below say which rows that will be.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every row of an attrs list as plain strings, nothing dropped (a new row is empty on purpose). */
function draftRows<K extends string>(value: unknown, keys: readonly K[], max: number): Record<K, string>[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .slice(0, max)
    .map((item) => Object.fromEntries(keys.map((key) => [key, typeof item[key] === "string" ? item[key] : ""])) as Record<K, string>);
}

export const draftSteps = (attrs: Record<string, unknown>): ChallengeStep[] =>
  draftRows(attrs.steps, ["title", "body"], MAX_QUICK_START_STEPS);

export const draftCommands = (attrs: Record<string, unknown>): ChallengeCommand[] =>
  draftRows(attrs.commands, ["command", "description"], MAX_CHALLENGE_COMMANDS);

export const draftSettings = (attrs: Record<string, unknown>): ChallengeSetting[] =>
  draftRows(attrs.settings, ["category", "name", "default", "description", "config_key"], MAX_CHALLENGE_SETTINGS);

export const EMPTY_STEP: ChallengeStep = { title: "", body: "" };
export const EMPTY_COMMAND: ChallengeCommand = { command: "", description: "" };

// ---- Any list ----

/** The list with `row` put in at `at` (the end by default). Unchanged when the list is full. */
export function withRow<T>(rows: readonly T[], row: T, max: number, at = rows.length): T[] {
  if (rows.length >= max) return [...rows];
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

export function withoutRow<T>(rows: readonly T[], index: number): T[] {
  return rows.filter((_, i) => i !== index);
}

/** Row `from` and row `to` swapped. Unchanged when either is outside the list. */
function swapped<T>(rows: readonly T[], from: number, to: number): T[] {
  const next = [...rows];
  if (from < 0 || to < 0 || from >= rows.length || to >= rows.length) return next;
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** The row one place up (-1) or down (1). Unchanged at the ends. */
export function movedRow<T>(rows: readonly T[], index: number, delta: -1 | 1): T[] {
  return swapped(rows, index, index + delta);
}

export function patchedRow<T extends object>(rows: readonly T[], index: number, patch: Partial<T>): T[] {
  return rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
}

// ---- Settings, grouped by their /challenge set category ----

export interface CategoryGroup {
  category: string;
  /** Where its settings are in the block's list, in list order. */
  indexes: number[];
}

/** Settings by category, in the order each category first appears. */
export function categoryGroups(settings: readonly Pick<ChallengeSetting, "category">[]): CategoryGroup[] {
  const groups = new Map<string, number[]>();
  settings.forEach((setting, index) => groups.set(setting.category, [...(groups.get(setting.category) ?? []), index]));
  return [...groups].map(([category, indexes]) => ({ category, indexes }));
}

export const emptySetting = (category: string): ChallengeSetting => ({
  category,
  name: "",
  default: "",
  description: "",
  config_key: "",
});

/** Every setting of category `from` moved to `to` (a rename; an existing name merges the two). */
export function renamedCategory(settings: readonly ChallengeSetting[], from: string, to: string): ChallengeSetting[] {
  return settings.map((setting) => (setting.category === from ? { ...setting, category: to } : setting));
}

export function withoutCategory(settings: readonly ChallengeSetting[], category: string): ChallengeSetting[] {
  return settings.filter((setting) => setting.category !== category);
}

/** A new, empty setting right after the category's last one. Returns its index, null when the list is full. */
export function withSetting(
  settings: readonly ChallengeSetting[],
  category: string,
): { settings: ChallengeSetting[]; index: number | null } {
  if (settings.length >= MAX_CHALLENGE_SETTINGS) return { settings: [...settings], index: null };
  const last = categoryGroups(settings).find((group) => group.category === category)?.indexes.at(-1);
  const index = last === undefined ? settings.length : last + 1;
  return { settings: withRow(settings, emptySetting(category), MAX_CHALLENGE_SETTINGS, index), index };
}

/** A name no category has yet: "untitled", then "untitled-2" and on. */
export function newCategoryName(settings: readonly ChallengeSetting[]): string {
  const taken = new Set(settings.map((setting) => setting.category));
  let name = "untitled";
  for (let n = 2; taken.has(name); n += 1) name = `untitled-${n}`;
  return name;
}

/** A new category at the end, with one empty setting. Null index when the list is full. */
export function withCategory(settings: readonly ChallengeSetting[]): {
  settings: ChallengeSetting[];
  category: string;
  index: number | null;
} {
  const category = newCategoryName(settings);
  const full = settings.length >= MAX_CHALLENGE_SETTINGS;
  return {
    settings: full ? [...settings] : [...settings, emptySetting(category)],
    category,
    index: full ? null : settings.length,
  };
}

/** A setting swapped with the one before (-1) or after (1) it in its own category. Returns where it went. */
export function movedSetting(
  settings: readonly ChallengeSetting[],
  index: number,
  delta: -1 | 1,
): { settings: ChallengeSetting[]; index: number } {
  const category = settings[index]?.category;
  const indexes = categoryGroups(settings).find((group) => group.category === category)?.indexes ?? [];
  const target = indexes[indexes.indexOf(index) + delta];
  if (target === undefined) return { settings: [...settings], index };
  return { settings: swapped(settings, index, target), index: target };
}

// ---- What sanitizeDoc will drop on save ----

const filled = (...values: string[]) => values.some((value) => value.trim() !== "");

/** Why a command row won't make it to the page, or null. A row left fully empty goes quietly. */
export function commandWarning(row: ChallengeCommand): string | null {
  const command = row.command.trim();
  if (!command) return filled(row.description) ? "Add the command, or this row is left off the page." : null;
  return command.startsWith("/") ? null : "Commands start with /. Until then this row is left off the page.";
}

/** Why a setting row won't make it to the page (a blank category is the category's own warning), or null. */
export function settingWarning(row: ChallengeSetting): string | null {
  if (row.name.trim()) return null;
  return filled(row.default, row.description, row.config_key) ? "Add a name, or this setting is left off the page." : null;
}

export function categoryWarning(category: string): string | null {
  return category.trim() ? null : "Name the category, or its settings are left off the page.";
}
