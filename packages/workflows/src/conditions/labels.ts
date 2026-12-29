import type { OutputDef } from "../catalog/types";
import type { ConditionOp } from "./evaluate";

/** How each way to compare reads: "Viewers is at least 10". */
const OP_LABELS: Record<ConditionOp, string> = {
  eq: "is",
  neq: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  contains: "contains",
  not_contains: "doesn't contain",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  not_in: "is none of",
  exists: "has a value",
  not_exists: "is empty",
};

/** A time of day reads as before and after instead of less and more. */
const TIME_OP_LABELS: Partial<Record<ConditionOp, string>> = {
  gt: "is after",
  gte: "is at or after",
  lt: "is before",
  lte: "is at or before",
  eq: "is exactly",
  neq: "is not",
};

const ROLE_OP_LABELS: Partial<Record<ConditionOp, string>> = {
  contains: "has the role",
  not_contains: "doesn't have the role",
};

const FORMAT_LABELS = { time: TIME_OP_LABELS, roles: ROLE_OP_LABELS } as const satisfies Record<NonNullable<OutputDef["format"]>, unknown>;

/** How a way to compare reads for this value. */
export function opLabel(op: ConditionOp, value: Pick<OutputDef, "format"> | undefined): string {
  return (value?.format && FORMAT_LABELS[value.format][op]) ?? OP_LABELS[op];
}
