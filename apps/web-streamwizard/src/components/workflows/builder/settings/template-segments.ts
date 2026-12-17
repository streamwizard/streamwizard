/**
 * A template string as text and value pieces: "Thanks {{ event.from.name }}!"
 * is text, a value, text. The editor draws each value as a chip; joining the
 * pieces gives back the exact stored string, filters and spacing included.
 */

export type TemplateSegment = { type: "text"; text: string } | { type: "value"; raw: string; path: string };

const TOKEN = /\{\{\s*([A-Za-z0-9_.-]{1,200})\s*(?:\|[^}]*)?\}\}/g;

export function parseTemplate(value: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let last = 0;
  for (const match of value.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ type: "text", text: value.slice(last, index) });
    segments.push({ type: "value", raw: match[0], path: match[1] ?? "" });
    last = index + match[0].length;
  }
  if (last < value.length) segments.push({ type: "text", text: value.slice(last) });
  return segments;
}

export function joinTemplate(segments: readonly TemplateSegment[]): string {
  return segments.map((segment) => (segment.type === "text" ? segment.text : segment.raw)).join("");
}

/** How a picked value is stored. */
export function valueToken(path: string): string {
  return `{{ ${path} }}`;
}

/** The path when the whole template is one value ("{{ event.from.id }}"), else null. */
export function singleValuePath(value: string): string | null {
  const segments = parseTemplate(value.trim());
  const [only] = segments;
  return segments.length === 1 && only?.type === "value" ? only.path : null;
}
