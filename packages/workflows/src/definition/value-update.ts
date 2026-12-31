import type { Update } from "../catalog/state";
import { cutText } from "../lib/text";
import { isOneVariable, resolveTemplate, type TemplateScope } from "../variables/resolve";
import type { WorkflowDefinition, WorkflowNode } from "./schema";

/**
 * What an Update step makes of a saved value. Shared by the engine (what it
 * writes, and what a Try it run reports instead of writing) and by the Try it
 * preview, so all three give the same answer.
 */

/** A step that can't do this to the value, in words for the streamer. A real run fails on it, and so does a test. */
export class ValueProblem extends Error {}

export type ValueSettings = {
  /** What the value holds and keeps; null when nothing says so (a channel value a widget made takes any kind). */
  type: "number" | "text" | "boolean" | null;
  allowNegative: boolean;
};

export type SavedScalar = string | number | boolean;

export const NOT_A_NUMBER = "This value isn't a number, so you can't increase or decrease it. Pick something else in \"What to do\".";
export const NOT_YES_NO = "This value isn't a Yes or No. Pick something else in \"What to do\".";

/** A plain number the way people type it: not "007" or "1e5", which stay text. */
const PLAIN_NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/;
const MAX_TEXT = 500;
const MAX_OUTPUT = 1000;

/** How much an Update step adds, below 0 when it takes away: a plain number or a template that gives one ("{{ event.bits }}"). */
export function amountOf(config: Update, scope: TemplateScope): number {
  const text = resolveTemplate(config.value, scope, { maxLength: 50 });
  const amount = Number(text);
  if (text === "" || !Number.isFinite(amount)) throw new ValueProblem(`"How much" needs a number, and "${text}" isn't one.`);
  // Only a number the streamer filled in may be below 0, not one from a variable.
  if (amount < 0 && isOneVariable(config.value)) throw new ValueProblem(`"How much" needs a number of 0 or more, and "${text}" is below 0.`);
  return config.action === "take" ? 0 - amount : amount;
}

/** The yes or no a text is copied from, or null when it isn't exactly one ("Live: Yes", or a viewer who typed "true"). */
function copiedBoolean(template: string, scope: TemplateScope): boolean | null {
  if (!isOneVariable(template)) return null;
  const plain = resolveTemplate(template, scope, { plainBooleans: true });
  return plain === resolveTemplate(template, scope) ? null : plain === "true";
}

/** What "Set to", "Set to Yes" and "Set to No" save. */
export function changedTo(config: Update, scope: TemplateScope, type: ValueSettings["type"]): SavedScalar {
  if (config.action === "yes" || config.action === "no") {
    if (type !== "boolean" && type !== null) throw new ValueProblem(NOT_YES_NO);
    return config.action === "yes";
  }
  const text = resolveTemplate(config.value, scope, { maxLength: MAX_TEXT, maxValueLength: MAX_TEXT });
  switch (type) {
    case "text":
      return text;
    case "boolean": {
      const word = text.toLowerCase();
      if (word === "yes" || word === "true") return true;
      if (word === "no" || word === "false") return false;
      throw new ValueProblem(`This value is a Yes or No, and "${text}" isn't one.`);
    }
    case "number": {
      const number = Number(text);
      if (text === "" || !Number.isFinite(number)) throw new ValueProblem(`This value is a number, and "${text}" isn't one.`);
      return number;
    }
    case null:
      return copiedBoolean(config.value, scope) ?? (PLAIN_NUMBER.test(text) ? Number(text) : text);
  }
}

/** The value after the step, worked out the way the database does it: nothing yet counts as 0 or No. */
export function nextValue(config: Update, scope: TemplateScope, current: unknown, settings: ValueSettings): SavedScalar {
  const none = current === null || current === undefined;
  if (config.action === "flip") {
    if (!none && typeof current !== "boolean") throw new ValueProblem(NOT_YES_NO);
    return current !== true;
  }
  let next: SavedScalar;
  if (config.action === "add" || config.action === "take") {
    const amount = amountOf(config, scope);
    if (!none && typeof current !== "number") throw new ValueProblem(NOT_A_NUMBER);
    // The database counts in decimals: 1.1 + 2.2 is 3.3 there, not 3.3000000000000003.
    next = Number(((none ? 0 : (current as number)) + amount).toPrecision(15));
  } else {
    next = changedTo(config, scope, settings.type);
  }
  return typeof next === "number" && next < 0 && !settings.allowNegative ? 0 : next;
}

/** A stored value as a step output: outputs are scalar, so objects and lists go as JSON text. */
export function outputValue(value: unknown): SavedScalar | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  return cutText(typeof value === "string" ? value : JSON.stringify(value), MAX_OUTPUT);
}

/** Whose value a viewer step is about: the "Whose" field, or the event's viewer when it's empty. */
export function viewerIdOf(template: unknown, scope: TemplateScope, personId: string | null): string | null {
  if (typeof template !== "string" || template === "") return personId;
  const id = resolveTemplate(template, scope, { maxLength: 50 });
  return /^\d{1,20}$/.test(id) ? id : null;
}

/** A change a test run made on paper. `viewerId` is null for a channel value; no `value` means it was removed. */
export type TestChange = { key: string; viewerId: string | null; value?: SavedScalar };

/**
 * What the steps before `nodeId` did to saved values in this test run, in
 * order. A test writes nothing, so later steps read these on top of what is
 * saved: after "Flip", a check must see the flipped value.
 */
export function testChanges(def: WorkflowDefinition, nodeId: string, scope: TemplateScope, personId: string | null): TestChange[] {
  const before: WorkflowNode[] = [];
  const seen = new Set([nodeId]);
  let from = def.edges.find((edge) => edge.to === nodeId)?.from;
  while (from !== undefined && !seen.has(from)) {
    const id: string = from;
    seen.add(id);
    const node = def.nodes.find((n) => n.id === id);
    if (node) before.unshift(node);
    from = def.edges.find((edge) => edge.to === id)?.from;
  }
  return before.flatMap((node): TestChange[] => {
    const key = node.config?.key;
    if (typeof key !== "string") return [];
    const viewer = node.type === "state.viewer_update" || node.type === "state.viewer_remove";
    const viewerId = viewer ? viewerIdOf(node.config?.viewerId, scope, personId) : null;
    if (viewer && viewerId === null) return [];
    if (node.type === "state.channel_remove" || node.type === "state.viewer_remove") return [{ key, viewerId }];
    if (node.type !== "state.channel_update" && node.type !== "state.viewer_update") return [];
    // Null: the step was skipped and changed nothing.
    const value = outputValue(scope.steps?.[node.id]?.value);
    return value === null ? [] : [{ key, viewerId, value }];
  });
}
