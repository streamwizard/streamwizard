import type { Condition, ConditionLeaf } from "@repo/workflows/conditions/evaluate";

/**
 * The panel shows a condition as groups of checks: every check in a group
 * must hold (AND), and one group holding is enough (OR). Stored as
 * `{ all: [...] }` for one group, `{ any: [{ all: [...] }, ...] }` for more.
 */

export type ConditionGroups = ConditionLeaf[][];

const isLeaf = (condition: Condition): condition is ConditionLeaf => "field" in condition;

function group(condition: Condition): ConditionLeaf[] | null {
  if (isLeaf(condition)) return [condition];
  if ("all" in condition && condition.all.every(isLeaf)) return condition.all as ConditionLeaf[];
  return null;
}

/** The groups of a stored condition, older flat shapes included. Null when it's nested deeper than the panel shows. */
export function toGroups(value: unknown): ConditionGroups | null {
  if (!value || typeof value !== "object") return [[]];
  const condition = value as Condition;
  if ("any" in condition) {
    const groups = condition.any.map(group);
    return groups.every((g) => g !== null) ? (groups as ConditionGroups) : null;
  }
  const only = group(condition);
  return only ? [only] : null;
}

export function fromGroups(groups: ConditionGroups): Condition {
  if (groups.length === 1) return { all: groups[0] ?? [] };
  return { any: groups.map((checks) => ({ all: checks })) };
}
