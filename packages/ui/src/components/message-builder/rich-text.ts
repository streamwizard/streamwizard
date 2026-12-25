import { tokenize } from "@repo/discord-message";
import { MASKED_LINK } from "./links";

// The slice of Discord markdown the preview understands: bold, italic,
// underline, strikethrough, inline code, masked links, bare links,
// placeholders, and a backslash that keeps the character behind it as typed.
// Pure, so it is tested without a DOM.

export type RichNode =
  | { type: "text"; value: string }
  | { type: "variable"; key: string; raw: string }
  | { type: "link"; href: string; children: RichNode[]; /** [text](address), not a bare address. */ masked?: true }
  | { type: "code"; value: string }
  | { type: "bold" | "italic" | "underline" | "strike"; children: RichNode[] };

/** Text up to where its style ends, on one line. A character behind a backslash is only itself, so \* ends nothing. */
const until = (end: string) => String.raw`((?:\\[^\n]|(?!${end})[^\\\n])+)${end}`;

// Order matters: a backslash and code first so nothing they hold is styled, ** before *, __ before _.
const RULES: { pattern: RegExp; build: (match: RegExpExecArray, inner: (text: string) => RichNode[]) => RichNode }[] = [
  { pattern: /\\([^0-9A-Za-z\s])/u, build: (m) => ({ type: "text", value: m[1] ?? "" }) },
  { pattern: /`([^`\n]+)`/, build: (m) => ({ type: "code", value: m[1] ?? "" }) },
  {
    pattern: new RegExp(MASKED_LINK),
    build: (m, inner) => ({ type: "link", href: m[2] ?? "", children: inner(m[1] ?? ""), masked: true }),
  },
  { pattern: /https?:\/\/[^\s<>)]+/, build: (m) => ({ type: "link", href: m[0], children: [{ type: "text", value: m[0] }] }) },
  { pattern: new RegExp(String.raw`\*\*${until(String.raw`\*\*`)}`), build: (m, inner) => ({ type: "bold", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(`__${until("__")}`), build: (m, inner) => ({ type: "underline", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(`~~${until("~~")}`), build: (m, inner) => ({ type: "strike", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(String.raw`\*${until(String.raw`\*`)}`), build: (m, inner) => ({ type: "italic", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(String.raw`(?<!\w)_${until("_")}(?!\w)`), build: (m, inner) => ({ type: "italic", children: inner(m[1] ?? "") }) },
];

/**
 * Markdown first, placeholders inside what is left, so **Welcome to
 * [server.name]** is bold with a chip in it. `keys` are the variables there are.
 */
export function parseRichText(text: string, keys: readonly string[] = []): RichNode[] {
  if (!text) return [];
  const inner = (part: string) => parseRichText(part, keys);
  let first: { match: RegExpExecArray; rule: (typeof RULES)[number] } | null = null;
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (match && (first === null || match.index < first.match.index)) first = { match, rule };
  }
  if (!first) return tokenize(text, keys);
  const { match, rule } = first;
  return [...tokenize(text.slice(0, match.index), keys), rule.build(match, inner), ...inner(text.slice(match.index + match[0].length))];
}
