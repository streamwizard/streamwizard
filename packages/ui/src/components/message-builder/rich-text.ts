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

/**
 * Text up to where its style ends, on one line. A character behind a backslash
 * is only itself, so \* ends nothing. Of ***both*** the last two end the bold.
 */
const until = (end: string, notBefore: string) =>
  String.raw`((?:\\[^\n]|(?!${end}(?!${notBefore}))[^\\\n])+)${end}(?!${notBefore})`;

type Build = (match: RegExpExecArray, inner: (text: string) => RichNode[]) => RichNode;

const bareLink = (href: string): RichNode => ({ type: "link", href, children: [{ type: "text", value: href }] });

// "y": a rule looks at one place in the text and nowhere behind it, or every key in a long text would take seconds.
const RULES: { pattern: RegExp; build: Build }[] = [
  { pattern: /\\([^0-9A-Za-z\s])/uy, build: (m) => ({ type: "text", value: m[1] ?? "" }) },
  { pattern: /`([^`\n]+)`/y, build: (m) => ({ type: "code", value: m[1] ?? "" }) },
  {
    pattern: new RegExp(MASKED_LINK, "y"),
    build: (m, inner) => ({ type: "link", href: m[2] ?? "", children: inner(m[1] ?? ""), masked: true }),
  },
  // Discord leaves a full stop or a comma out of the address, and doesn't show the <> that turn its preview off.
  { pattern: /https?:\/\/[^\s<>)]*[^\s<>).,:;"'\]]/y, build: (m) => bareLink(m[0]) },
  { pattern: /<(https?:\/\/[^\s<>]+)>/y, build: (m) => bareLink(m[1] ?? "") },
  { pattern: new RegExp(String.raw`\*\*${until(String.raw`\*\*`, String.raw`\*`)}`, "y"), build: (m, inner) => ({ type: "bold", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(`__${until("__", "_")}`, "y"), build: (m, inner) => ({ type: "underline", children: inner(m[1] ?? "") }) },
  { pattern: new RegExp(`~~${until("~~", "_")}`, "y"), build: (m, inner) => ({ type: "strike", children: inner(m[1] ?? "") }) },
  // A star with a space on its inside is a star: 2 * 3 * 4.
  {
    pattern: /\*(?!\s)((?:\*\*|\\[^\n]|[^\S\n]+(?=[^\s*]|\*\*)|[^\s*\\])+?)\*(?!\*)/y,
    build: (m, inner) => ({ type: "italic", children: inner(m[1] ?? "") }),
  },
  { pattern: /(?<!\w)_((?:__|\\[^\n]|[^_\\\n])+?)_(?!\w)/y, build: (m, inner) => ({ type: "italic", children: inner(m[1] ?? "") }) },
];

/** What starts at this place in the text. Only ** and *, or __ and _, can both fit: then Discord takes the longest. */
function findAt(text: string, at: number): { match: RegExpExecArray; build: Build } | null {
  let found: { match: RegExpExecArray; build: Build } | null = null;
  for (const { pattern, build } of RULES) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match && (!found || match[0].length > found.match[0].length)) found = { match, build };
  }
  return found;
}

/**
 * Markdown first, placeholders inside what is left, so **Welcome to
 * [server.name]** is bold with a chip in it. `keys` are the variables there are.
 */
export function parseRichText(text: string, keys: readonly string[] = []): RichNode[] {
  const inner = (part: string) => parseRichText(part, keys);
  const nodes: RichNode[] = [];
  let plainFrom = 0;
  let at = 0;
  while (at < text.length) {
    const found = findAt(text, at);
    if (!found) {
      at += 1;
      continue;
    }
    nodes.push(...tokenize(text.slice(plainFrom, at), keys), found.build(found.match, inner));
    at += found.match[0].length;
    plainFrom = at;
  }
  return [...nodes, ...tokenize(text.slice(plainFrom), keys)];
}
