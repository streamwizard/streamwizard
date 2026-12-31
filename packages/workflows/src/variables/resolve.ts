import { QUOTE_LIMITS } from "@repo/schemas/quotes";
import { cutText } from "../lib/text";

/**
 * Template variables in step text: `{{ event.from.name }}`, with an optional
 * fallback for an empty value: `{{ event.from.name | "someone" }}`.
 *
 * The builder inserts these as chips; users never type them. Values go in as
 * plain text with a length cap. An unknown variable is an error, so a step
 * fails loudly instead of sending a message with a hole in it.
 */

import { isStatePath } from "./state-paths";

const TOKEN = /\{\{\s*([A-Za-z0-9_.-]{1,200})\s*(?:\|\s*"([^"{}]{0,100})"\s*)?\}\}/g;

/** Built-in values that don't come from the event or an earlier step. */
export const GLOBAL_VARIABLES = ["random_number", "date", "time", "weekday"] as const;
export type GlobalVariable = (typeof GLOBAL_VARIABLES)[number];

export type ResolveOptions = {
  /** Cap for one inserted value. Default 200, and 400 for one of an earlier step: a quote is that long. */
  maxValueLength?: number;
  /** Cap for the whole result (Twitch chat allows 500). Default 500. */
  maxLength?: number;
  /** IANA zone for date, time and weekday. Default the scope's, else UTC. */
  timeZone?: string;
  /** Keep a yes or no as "true" / "false", for a text that is read back as a value. Default "Yes" / "No", which people read. */
  plainBooleans?: boolean;
  now?: () => Date;
  random?: () => number;
};

export type TemplateScope = {
  event: unknown;
  steps?: Record<string, Record<string, unknown>>;
  /** The workflow's timezone (definition/time-zone.ts). */
  timeZone?: string;
  /** Channel values the step uses (`state.deaths`), loaded by the engine before it runs. */
  state?: Record<string, unknown>;
  /** The event's viewer's values the step uses (`viewer.points`). */
  viewer?: Record<string, unknown>;
};

export class UnknownVariableError extends Error {
  constructor(readonly path: string) {
    super(`Unknown variable "${path}"`);
    this.name = "UnknownVariableError";
  }
}

/** A template in pieces: what is typed, and the values in it. Joining `text` and `raw` gives back the exact template. */
export type TemplateSegment = { type: "text"; text: string } | { type: "value"; raw: string; path: string; fallback: string };

export function templateSegments(template: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let last = 0;
  for (const match of template.matchAll(TOKEN)) {
    if (match.index > last) segments.push({ type: "text", text: template.slice(last, match.index) });
    segments.push({ type: "value", raw: match[0], path: match[1] as string, fallback: match[2] ?? "" });
    last = match.index + match[0].length;
  }
  if (last < template.length) segments.push({ type: "text", text: template.slice(last) });
  return segments;
}

/** Every variable path a template uses, for save-time checks. */
export function templatePaths(template: string): string[] {
  return [...template.matchAll(TOKEN)].map((m) => m[1] as string);
}

/** Starts like a value ("{{ event.name"). Braces for fun ("{{{(>_<)}}}") don't. */
const UNREAD = /\{\{\s*[A-Za-z0-9_-]+\.[A-Za-z0-9_-][^{}]*\}{0,2}/;

/** The first thing in a template that looks like a value but isn't read as one, such as a fallback without quotes: it would be posted as it's typed. */
export function unreadValue(template: string): string | null {
  for (const segment of templateSegments(template)) {
    const found = segment.type === "text" && UNREAD.exec(segment.text);
    if (found) return found[0];
  }
  return null;
}

/** What to tell somebody who saves such a text, or null when every value in it is read. */
export function unreadValueProblem(template: string): string | null {
  const found = unreadValue(template);
  return found && `People would see "${cutText(found.trim(), 60)}" as it's typed. Remove it and pick the value from the list.`;
}

const ONLY_VALUE = /^\s*\{\{\s*([A-Za-z0-9_.-]{1,200})\s*\}\}\s*$/;

/** The path of a setting that is one value and nothing else ("{{ event.member.id }}"), else null. */
export function onlyValuePath(value: string): string | null {
  return ONLY_VALUE.exec(value)?.[1] ?? null;
}

/** The paths a template has nothing to fall back on for: an empty value there leaves a hole. */
export function pathsWithoutFallback(template: string): string[] {
  return [...template.matchAll(TOKEN)].filter((m) => !m[2]?.trim()).map((m) => m[1] as string);
}

/** A template with every value token replaced by `replace(path, fallback)`: for showing it, not for running it. */
export function replaceValues(template: string, replace: (path: string, fallback: string | undefined) => string): string {
  return template.replace(TOKEN, (_token, path: string, fallback: string | undefined) => replace(path, fallback));
}

/** True when the whole text is one variable, with nothing around it. */
export function isOneVariable(template: string): boolean {
  const text = template.trim();
  const tokens = [...text.matchAll(TOKEN)];
  return tokens.length === 1 && tokens[0]?.[0] === text;
}

function globalValue(name: string, options: ResolveOptions): string | undefined {
  const now = (options.now ?? (() => new Date()))();
  const timeZone = options.timeZone ?? "UTC";
  switch (name as GlobalVariable) {
    case "random_number":
      return String(Math.floor((options.random ?? Math.random)() * 100) + 1);
    case "date":
      return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    case "time":
      return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
    case "weekday":
      return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(now);
    default:
      return undefined;
  }
}

/**
 * The built-in values as a scope part, for conditions ("Only if Random number
 * ≤ 50"): `{ global: { random_number: 37, date: "2026-12-17", ... } }`. One
 * draw per call, so every check in one step sees the same random number.
 * The random number is a number here, so "less than" compares numbers.
 */
export function globalScope(options: ResolveOptions = {}): { global: Record<GlobalVariable, string | number> } {
  const values = Object.fromEntries(GLOBAL_VARIABLES.map((name) => [name, globalValue(name, options) ?? ""])) as Record<GlobalVariable, string | number>;
  values.random_number = Number(values.random_number);
  return { global: values };
}

function isPlainList(value: unknown): value is (string | number)[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number");
}

/** Things of Discord, each with its id: a member's roles. */
function isNamedList(value: unknown): value is { name: string }[] {
  return Array.isArray(value) && value.every((v) => typeof v === "object" && v !== null && typeof v.name === "string");
}

/** Plain text: no control characters or line breaks from a viewer-supplied value. */
function toText(value: unknown, path: string, maxValueLength: number, plainBooleans = false): string {
  let text: string;
  if (value === null || value === undefined) text = "";
  else if (typeof value === "boolean" && !plainBooleans) text = value ? "Yes" : "No";
  else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") text = String(value);
  else if (isPlainList(value)) text = value.join(", ");
  else if (isNamedList(value)) text = value.map(({ name }) => name).join(", ");
  else throw new UnknownVariableError(path);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
  return cutText(text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(), maxValueLength);
}

function lookup(path: string, scope: TemplateScope, options: ResolveOptions): unknown {
  const [root, ...rest] = path.split(".");
  if (root === "global" && rest.length === 1) {
    const value = globalValue(rest[0] as string, { ...options, timeZone: options.timeZone ?? scope.timeZone });
    if (value === undefined) throw new UnknownVariableError(path);
    return value;
  }
  if (root === "state" || root === "viewer") {
    if (!isStatePath(path)) throw new UnknownVariableError(path);
    // Keys change outside the workflow: a value that isn't there is empty, so the fallback applies.
    const values = (root === "state" ? scope.state : scope.viewer) ?? {};
    const value = Object.hasOwn(values, rest[0] as string) ? values[rest[0] as string] : null;
    // A widget can save an object, and can do so after this workflow was made: show it as text rather than fail the step.
    return value !== null && typeof value === "object" && !isPlainList(value) ? JSON.stringify(value) : value;
  }
  if (root !== "event" && root !== "steps") throw new UnknownVariableError(path);
  if (rest.length === 0) throw new UnknownVariableError(path);
  let current: unknown = root === "event" ? scope.event : (scope.steps ?? {});
  for (const key of rest) {
    // A null on the way is an empty value: an anonymous gifter has no name, and the fallback applies.
    if (current === null) return null;
    // A missing key is an unknown variable, so a step fails loudly instead of sending a hole.
    if (typeof current !== "object" || !Object.hasOwn(current, key)) throw new UnknownVariableError(path);
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Marks where a value turned out empty. Values can't hold it: control characters are stripped. */
const EMPTY = "\u0000";
/** Spaces and empty values in a row, and the punctuation after them. Takes the whole row at once. */
const GAP = /[ \t\u0000]+(?=([,.!?]+(?:\s|$))?)/g;

/**
 * Replaces every `{{ path }}` in a template. Empty values use the token's
 * fallback, or disappear without leaving double spaces. Throws
 * UnknownVariableError for a path the scope doesn't have.
 */
export function resolveTemplate(template: string, scope: TemplateScope, options: ResolveOptions = {}): string {
  const maxLength = options.maxLength ?? 500;
  const out = template.replaceAll(EMPTY, "").replace(TOKEN, (_match, path: string, fallback: string | undefined) => {
    const maxValueLength = options.maxValueLength ?? (path.startsWith("steps.") ? QUOTE_LIMITS.text : 200);
    const text = toText(lookup(path, scope, options), path, maxValueLength, options.plainBooleans);
    return text || (fallback ?? "").trim() || EMPTY;
  });
  // "Thanks {{ gifter }} !" without a gifter is "Thanks!". A space the streamer typed elsewhere stays ("type !join").
  const tidy = out.replace(GAP, (gap, punctuation: string | undefined) => {
    const spaces = gap.replaceAll(EMPTY, "");
    if (spaces !== gap && punctuation) return "";
    return spaces.length > 1 ? " " : spaces;
  });
  return cutText(tidy.trim(), maxLength);
}
