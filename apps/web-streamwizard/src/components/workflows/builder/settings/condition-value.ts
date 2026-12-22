import type { ConditionLeaf, ConditionOp } from "@repo/workflows/conditions/evaluate";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";

/** The text in a check's box as the value it stores. An empty number box stores nothing: the check isn't filled in yet, it isn't 0. */
export function parseValue(raw: string, op: ConditionOp, type: WorkflowVariable["type"]): ConditionLeaf["value"] {
  if (op === "exists" || op === "not_exists") return undefined;
  if (op === "in" || op === "not_in") {
    const items = raw.split(",").map((part) => part.trim()).filter(Boolean);
    return type === "number" ? items.map(Number).filter(Number.isFinite) : items;
  }
  if (type === "number") return raw === "" ? undefined : Number(raw);
  if (type === "boolean") return raw === "true";
  return raw;
}

/** A stored value as the text in the check's box. */
export function showValue(value: ConditionLeaf["value"]): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : String(value);
}
