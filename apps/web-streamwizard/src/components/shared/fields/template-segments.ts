import { type TemplateSegment, templateSegments } from "@repo/workflows/variables/resolve";

/**
 * A template string as text and value pieces: "Thanks {{ event.from.name }}!"
 * is text, a value, text. The editor draws each value as a chip; joining the
 * pieces gives back the exact stored string, filters and spacing included.
 * The engine's own reading, so a chip is always something it fills in.
 */
export type { TemplateSegment };
export const parseTemplate = templateSegments;

export function joinTemplate(segments: readonly TemplateSegment[]): string {
  return segments.map((segment) => (segment.type === "text" ? segment.text : segment.raw)).join("");
}

/** Longest text to say instead of an empty value: what the engine reads. */
export const MAX_FALLBACK = 100;

/** What a fallback can hold: quotes and braces would end the token early. */
export function cleanFallback(text: string): string {
  return text.replaceAll('"', "'").replace(/[{}\r\n]/g, "").slice(0, MAX_FALLBACK);
}

/** How a picked value is stored, with what to say when it's empty. */
export function valueToken(path: string, fallback = ""): string {
  const text = cleanFallback(fallback).trim();
  return text ? `{{ ${path} | "${text}" }}` : `{{ ${path} }}`;
}

/** The path when the whole template is one value ("{{ event.from.id }}"), else null. */
export function singleValuePath(value: string): string | null {
  const segments = parseTemplate(value.trim());
  const [only] = segments;
  return segments.length === 1 && only?.type === "value" ? only.path : null;
}

/** The date, the time and a random number always have a value. */
export function canBeEmpty(path: string): boolean {
  return !path.startsWith("global.");
}

/** Whether a text has a value that can turn out empty. */
export function hasValueThatCanBeEmpty(value: string): boolean {
  return parseTemplate(value).some((segment) => segment.type === "value" && canBeEmpty(segment.path));
}
