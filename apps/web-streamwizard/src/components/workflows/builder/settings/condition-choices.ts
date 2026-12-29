import { type ConditionLeaf, type ConditionOp, evaluateCondition } from "@repo/workflows/conditions/evaluate";

type Choice = { value: string; label: string };
type Picked = string | number | boolean;

export const YES_NO: Choice[] = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
];

/** How to compare a value that only has fixed choices (a tier): there is no text to search in. */
export const CHOICE_OPS: ConditionOp[] = ["eq", "neq", "in", "not_in", "exists", "not_exists"];

/** The choice a stored value means to the check itself, so "friday" and Friday are the same one. */
function choiceOf(value: Picked, choices: readonly Choice[]): Choice | undefined {
  return choices.find((choice) => evaluateCondition({ field: "it", op: "eq", value }, { it: choice.value }));
}

/** What a check has picked. An empty text is nothing yet, unless it's a choice itself ("Not subscribed"). */
export function pickedValues(value: ConditionLeaf["value"], choices: readonly Choice[]): Picked[] {
  return (value === undefined ? [] : [value].flat()).filter((v) => v !== "" || choiceOf(v, choices));
}

/** A picked value as a choice. One typed before there was a list to pick from keeps its text. */
export function asChoice(value: Picked, choices: readonly Choice[]): Choice {
  return choiceOf(value, choices) ?? { value: String(value), label: `"${value}" (not in the list)` };
}

/** What's picked, carried over to another way to compare. Several can't go in a check for one. */
export function choicesForOp(value: ConditionLeaf["value"], op: ConditionOp, choices: readonly Choice[]): ConditionLeaf["value"] {
  if (op === "exists" || op === "not_exists") return undefined;
  const picked = pickedValues(value, choices).map((v) => asChoice(v, choices).value);
  if (op === "in" || op === "not_in") return picked;
  return picked.length === 1 ? picked[0] : undefined;
}
