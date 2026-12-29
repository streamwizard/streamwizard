import { z } from "zod";
import { PATH_PATTERN, readPath } from "../lib/path";
import { isStatePath } from "../variables/state-paths";

/**
 * Conditions are a small JSON tree evaluated on the server. No user code runs:
 * a leaf compares one variable with one value, groups combine leaves.
 *
 *   { all: [{ field: "event.viewers", op: "gte", value: 10 },
 *           { not: { field: "event.from.login", op: "in", value: ["spambot"] } }] }
 */

export const CONDITION_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "in",
  "not_in",
  "exists",
  "not_exists",
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

/** Bounds that keep a stored condition cheap to evaluate and to render. */
export const MAX_CONDITION_NODES = 50;
export const MAX_CONDITION_DEPTH = 5;

const ScalarSchema = z.union([z.string().max(500), z.number().finite(), z.boolean()]);

const LeafSchema = z.object({
  field: z.string().max(200).regex(PATH_PATTERN),
  op: z.enum(CONDITION_OPS),
  value: z.union([ScalarSchema, z.array(z.union([z.string().max(500), z.number().finite()])).max(100)]).optional(),
});

export type ConditionLeaf = z.infer<typeof LeafSchema>;
export type Condition = ConditionLeaf | { all: Condition[] } | { any: Condition[] } | { not: Condition };

const NodeSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    LeafSchema,
    z.object({ all: z.array(NodeSchema).min(1).max(MAX_CONDITION_NODES) }),
    z.object({ any: z.array(NodeSchema).min(1).max(MAX_CONDITION_NODES) }),
    z.object({ not: NodeSchema }),
  ]),
);

function measure(condition: Condition, depth: number): { nodes: number; depth: number } {
  if ("field" in condition) return { nodes: 1, depth };
  const children = "not" in condition ? [condition.not] : "all" in condition ? condition.all : condition.any;
  let nodes = 1;
  let deepest = depth;
  for (const child of children) {
    const m = measure(child, depth + 1);
    nodes += m.nodes;
    deepest = Math.max(deepest, m.depth);
  }
  return { nodes, depth: deepest };
}

export const ConditionSchema = NodeSchema.superRefine((condition, ctx) => {
  const { nodes, depth } = measure(condition, 1);
  if (nodes > MAX_CONDITION_NODES) ctx.addIssue({ code: "custom", message: "This condition has too many parts." });
  if (depth > MAX_CONDITION_DEPTH) ctx.addIssue({ code: "custom", message: "This condition is nested too deeply." });
});

/** Every single check in a condition, however its groups are nested. */
export function conditionLeaves(condition: Condition): ConditionLeaf[] {
  if ("field" in condition) return [condition];
  if ("not" in condition) return conditionLeaves(condition.not);
  return ("all" in condition ? condition.all : condition.any).flatMap(conditionLeaves);
}

/** Every variable path a condition reads, for save-time checks. */
export function conditionFields(condition: Condition): string[] {
  return conditionLeaves(condition).map((leaf) => leaf.field);
}

/**
 * Whether a check has something to compare with. An empty text says nothing
 * ("contains" would always be true): that's what "is empty" is for. It counts
 * when it is one of the value's own choices ("Not subscribed" for a sub tier).
 * A check without its value still parses, so the builder can show it half filled in.
 */
export function isFinishedCheck(leaf: ConditionLeaf, options: readonly { value: string }[] = []): boolean {
  const { op, value } = leaf;
  if (op === "exists" || op === "not_exists") return true;
  if (op === "in" || op === "not_in") return Array.isArray(value) && value.length > 0;
  if (value === "") return (op === "eq" || op === "neq") && options.some((option) => option.value === "");
  return value !== undefined && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function asText(value: unknown): string {
  return String(value).toLowerCase();
}

/** A yes or no, also as the word people type and read for it. Any other text stays itself. */
function yesNo(value: unknown): string {
  const text = asText(value);
  return text === "yes" ? "true" : text === "no" ? "false" : text;
}

/** eq for one pair: numbers numerically, everything else as case-insensitive text. */
function equals(actual: unknown, expected: unknown): boolean {
  const a = asNumber(actual);
  const b = asNumber(expected);
  if (a !== null && b !== null) return a === b;
  if (typeof actual === "boolean" || typeof expected === "boolean") return yesNo(actual) === yesNo(expected);
  return asText(actual) === asText(expected);
}

/** A time of day ("20:00") as minutes since midnight, or null for anything else. */
function asMinutes(value: unknown): number | null {
  const [, hours, minutes] = (typeof value === "string" && /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim())) || [];
  return hours === undefined ? null : Number(hours) * 60 + Number(minutes);
}

/** More or less, for two numbers or two times of day. */
function compare(actual: unknown, expected: unknown, test: (a: number, b: number) => boolean): boolean {
  const a = asNumber(actual) ?? asMinutes(actual);
  const b = asNumber(expected) ?? asMinutes(expected);
  if ((asNumber(actual) === null) !== (asNumber(expected) === null)) return false;
  return a !== null && b !== null && test(a, b);
}

function textOp(actual: unknown, expected: unknown, test: (a: string, b: string) => boolean): boolean {
  if (expected === undefined || Array.isArray(expected)) return false;
  return test(asText(actual), asText(expected));
}

/**
 * Whether a list (a member's roles) has this one, by its id. Compared as the
 * text it is: two Discord ids can be the same number once they are rounded.
 */
function listHas(list: readonly unknown[], expected: ConditionLeaf["value"]): boolean {
  return list.some((item) => (item && typeof item === "object" && "id" in item ? item.id : item) === expected);
}

function evaluateLeaf(leaf: ConditionLeaf, scope: unknown): boolean {
  const found = readPath(scope, leaf.field);
  // A saved yes or no that isn't there (deleted, or not made yet) is a No, as for Flip.
  const actual = (found === undefined || found === null) && typeof leaf.value === "boolean" && isStatePath(leaf.field) ? false : found;
  const missing = actual === undefined || actual === null;
  // A viewer who wrote nothing gives "", and a text of only spaces shows as
  // nothing (a template trims it and uses its fallback). 0 and false are values.
  const empty = missing || (typeof actual === "string" && actual.trim() === "") || (Array.isArray(actual) && actual.length === 0);
  if (leaf.op === "exists") return !empty;
  if (leaf.op === "not_exists") return empty;
  // A missing value never matches, not even "neq": a condition on data the
  // event doesn't have should not quietly pass.
  if (missing) return false;

  const v = leaf.value;
  if (Array.isArray(actual)) {
    if (v === undefined || v === "") return false;
    return leaf.op === "contains" ? listHas(actual, v) : leaf.op === "not_contains" && !listHas(actual, v);
  }
  switch (leaf.op) {
    case "eq":
      return v !== undefined && !Array.isArray(v) && equals(actual, v);
    case "neq":
      return v !== undefined && !Array.isArray(v) && !equals(actual, v);
    case "gt":
      return compare(actual, v, (a, b) => a > b);
    case "gte":
      return compare(actual, v, (a, b) => a >= b);
    case "lt":
      return compare(actual, v, (a, b) => a < b);
    case "lte":
      return compare(actual, v, (a, b) => a <= b);
    case "contains":
      return textOp(actual, v, (a, b) => a.includes(b));
    case "not_contains":
      return textOp(actual, v, (a, b) => !a.includes(b));
    case "starts_with":
      return textOp(actual, v, (a, b) => a.startsWith(b));
    case "ends_with":
      return textOp(actual, v, (a, b) => a.endsWith(b));
    case "in":
      return Array.isArray(v) && v.some((item) => equals(actual, item));
    case "not_in":
      return Array.isArray(v) && !v.some((item) => equals(actual, item));
  }
}

/** Evaluates a parsed condition against a scope (`{ event, steps, global }`). Pure. */
export function evaluateCondition(condition: Condition, scope: unknown): boolean {
  if ("field" in condition) return evaluateLeaf(condition, scope);
  if ("not" in condition) return !evaluateCondition(condition.not, scope);
  if ("all" in condition) return condition.all.every((c) => evaluateCondition(c, scope));
  return condition.any.some((c) => evaluateCondition(c, scope));
}
