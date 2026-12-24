import type { PickerOption } from "./options";

// What the pickers list. Apart from options.ts, which is for the server: it
// brings the Discord API client along.

/** Adds the saved ids that aren't in the list, so a picker shows them instead of an empty field. */
export function withMissing(options: PickerOption[], ids: string[], missingText = "Unknown"): PickerOption[] {
  const missing = ids.filter((id) => !options.some((o) => o.value === id));
  if (!missing.length) return options;
  const group = options.some((o) => o.group) ? "Missing" : undefined;
  return [...options, ...missing.map((id) => ({ value: id, label: `${missingText} (${id})`, group }))];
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
