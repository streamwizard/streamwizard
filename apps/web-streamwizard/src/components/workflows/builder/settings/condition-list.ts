import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";

/** The values typed for "is one of", split at the commas. */
export function parseList(raw: string, type: WorkflowVariable["type"]): string[] | number[] {
  const items = raw.split(",").map((part) => part.trim()).filter(Boolean);
  return type === "number" ? items.map(Number).filter(Number.isFinite) : items;
}

/**
 * What an "is one of" box shows: the text as typed, so a comma or space at
 * the end stays, for as long as it means the stored list. A list that came
 * from somewhere else (an undo, another step) shows instead.
 */
export function listText(draft: string | null, value: ConditionLeaf["value"], type: WorkflowVariable["type"]): string {
  const list = value === undefined ? [] : [value].flat();
  const same = draft !== null && JSON.stringify(parseList(draft, type)) === JSON.stringify(list);
  return same ? draft : list.join(", ");
}
