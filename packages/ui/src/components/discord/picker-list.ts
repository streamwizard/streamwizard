import type { PickerOption } from "./options";

// What the pickers list. Apart from options.ts, which is for the server: it
// brings the Discord API client along.

/**
 * Adds the saved ids that aren't in the list, so a picker shows them instead of
 * an empty field: with the caller's words for one that is gone, or by their id.
 */
export function withMissing(options: PickerOption[], ids: string[], missingText?: string): PickerOption[] {
  const missing = ids.filter((id) => !options.some((o) => o.value === id));
  if (!missing.length) return options;
  const group = options.some((o) => o.group) ? "Missing" : undefined;
  return [...options, ...missing.map((id) => ({ value: id, label: missingText ?? `Unknown (${id})`, group }))];
}

/** A name as people type it: without the # of a channel, and in any case. */
const typed = (name: string): string => name.trim().replace(/^#/, "").toLowerCase();

/**
 * The options while somebody types. The first one that matches is what Enter
 * picks, so the one with exactly that name comes first, and what can't be
 * picked comes last.
 */
export function orderForSearch(options: PickerOption[], query: string): PickerOption[] {
  const name = typed(query);
  if (!name) return options;
  const rank = (option: PickerOption) => (typed(option.label) === name ? 0 : option.disabledReason === undefined ? 1 : 2);
  return [...options].sort((a, b) => rank(a) - rank(b));
}

export interface OptionGroup {
  value: string;
  items: PickerOption[];
}

// Base UI takes either a flat list or `{ value, items }` groups. Group only
// when options carry a group name, keeping first-appearance order.
export function groupOptions(options: PickerOption[]): PickerOption[] | OptionGroup[] {
  if (!options.some((o) => o.group)) return options;
  const groups = new Map<string, PickerOption[]>();
  for (const option of options) {
    const key = option.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  return [...groups].map(([value, items]) => ({ value, items }));
}
