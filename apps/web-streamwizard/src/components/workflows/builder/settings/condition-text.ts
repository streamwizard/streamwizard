import { type ConditionLeaf, type ConditionOp, isFinishedCheck } from "@repo/workflows/conditions/evaluate";
import { OP_LABELS, TIME_OP_LABELS } from "@repo/workflows/conditions/labels";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";
import { asChoice, pickedValues, YES_NO } from "./condition-choices";
import { toGroups } from "./condition-groups";
import { showValue } from "./condition-value";
import { type TemplateSegment, valueToken } from "@/components/shared/fields/template-segments";

/** How a way to compare reads for a value: a time of day is before or after. */
export function opLabel(op: ConditionOp, variable: WorkflowVariable | undefined): string {
  return (variable?.format === "time" ? TIME_OP_LABELS[op] : undefined) ?? OP_LABELS[op];
}

/** What a check compares with, as the panel shows it, or "…" while that isn't filled in. */
function comparedWith(leaf: ConditionLeaf, variable: WorkflowVariable | undefined): string {
  if (!isFinishedCheck(leaf, variable?.options)) return "…";
  const choices = variable?.type === "boolean" ? YES_NO : variable?.options;
  if (!choices) return showValue(leaf.value);
  return pickedValues(leaf.value, choices)
    .map((value) => asChoice(value, choices).label)
    .join(", ");
}

/**
 * A condition as one sentence for its card: "Viewer count is more than 50 and
 * Game is Chess, or …". Null without checks, or when it's nested deeper than
 * the panel shows.
 */
export function conditionText(condition: unknown, variables: readonly WorkflowVariable[]): TemplateSegment[] | null {
  const groups = toGroups(condition)?.filter((checks) => checks.length > 0);
  if (!groups?.length) return null;
  return groups.flatMap((checks, groupIndex) =>
    checks.flatMap((leaf, index): TemplateSegment[] => {
      const variable = variables.find((v) => v.path === leaf.field);
      const before = index > 0 ? " and " : groupIndex > 0 ? ", or " : "";
      const needsValue = leaf.op !== "exists" && leaf.op !== "not_exists";
      return [
        ...(before ? [{ type: "text" as const, text: before }] : []),
        { type: "value", raw: valueToken(leaf.field), path: leaf.field, fallback: "" },
        { type: "text", text: ` ${opLabel(leaf.op, variable)}${needsValue ? ` ${comparedWith(leaf, variable)}` : ""}` },
      ];
    }),
  );
}
