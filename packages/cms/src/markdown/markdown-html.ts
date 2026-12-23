import { splitTableRow } from "../challenge-readme";

// Markdown turned into HTML, from the clipboard or from an AI agent. The HTML
// then takes the same road as any other paste: cleanPastedHtml moves the headings to the levels a
// page has and takes images out, and the editor's schema decides what stays.
// So this only has to know the common syntax, and all text in it is escaped.

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#-]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(\S.*?)(?:\s+#+)?\s*$/;
const DIVIDER = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^( *)([-*+]|(\d{1,9})[.)])( +)(?=\S)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** An address, with a pair of brackets in it at most: …/Foo_(bar) */
const ADDRESS = String.raw`(?:[^()\s]|\([^()\s]*\))+`;
const LINK = new RegExp(String.raw`!?\[[^\]\n]+\]\((?:https?:|mailto:|\/|#)${ADDRESS}(?:\s+"[^"\n]*")?\)`);

const toLines = (text: string) => text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/\t/g, "    "));

function startsTable(lines: readonly string[], index: number): boolean {
  const rule = lines[index + 1] ?? "";
  return lines[index]!.includes("|") && rule.includes("|") && TABLE_RULE.test(rule);
}

/** A closing fence is at least as long as the one that opened it. -1 when there is none. */
function fenceEnd(lines: readonly string[], start: number, fence: string): number {
  return lines.findIndex((line, i) => i > start && line.trim().startsWith(fence) && /^([`~])\1*$/.test(line.trim()));
}

/**
 * Whether plain text was written as Markdown. One heading, code fence, table
 * or link is enough. A dash or a quote sign at the start of a line can be
 * anything, so those need a second one.
 */
export function looksLikeMarkdown(text: string): boolean {
  const lines = toLines(text);
  let signs = 0;
  for (const [index, line] of lines.entries()) {
    const fence = FENCE.exec(line);
    if (fence && fenceEnd(lines, index, fence[1]!) > 0) return true;
    if (startsTable(lines, index) || LINK.test(line)) return true;
    const heading = HEADING.exec(line);
    // "# Install" right above a command is a comment in a script.
    if (heading && (heading[1]!.length > 1 || !lines[index + 1]?.trim())) return true;
    if (heading || ITEM.test(line) || QUOTE.test(line)) signs += 1;
  }
  return signs > 1;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Stands for a line break until the text around it is escaped. */
const BREAK = "\u0001";

const INLINE = new RegExp(
  [
    String.raw`\\(?<literal>[!-/:-@[-\`{-~])`,
    "(?<ticks>`+)(?<code>[^`]|[^`].*?[^`])\\k<ticks>(?!`)",
    String.raw`(?<image>!)?\[(?<label>[^\]]*)\]\(<?(?<href>${ADDRESS}?)>?(?:\s+"[^"]*")?\)`,
    String.raw`<(?<url>https?:\/\/[^\s<>]+)>`,
    String.raw`(?<bold>\*\*|(?<!\w)__)(?=\S)(?<strong>.+?)(?<=\S)\k<bold>(?!\*)`,
    String.raw`~~(?=\S)(?<gone>.+?)(?<=\S)~~`,
    String.raw`(?<slant>\*|(?<!\w)_)(?=[^\s*_])(?<em>.+?)(?<=[^\s*_])\k<slant>(?![\w*])`,
  ].join("|"),
  "g",
);

/**
 * The longest stretch of text whose formatting is read. The patterns above look
 * for a closing sign from every opening one, which takes ages in one endless
 * paragraph. Longer text stays as it was typed.
 */
export const MAX_FORMATTED_TEXT = 5_000;

function inline(text: string): string {
  if (text.length > MAX_FORMATTED_TEXT) return escapeHtml(text);
  let html = "";
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const part = match.groups!;
    html += escapeHtml(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (part.literal) html += escapeHtml(part.literal);
    else if (part.code) html += `<code>${escapeHtml(part.code.replace(/^ (.*\S.*) $/, "$1"))}</code>`;
    else if (part.image) html += `<img src="${escapeHtml(part.href ?? "")}">`;
    else if (part.href) html += `<a href="${escapeHtml(part.href)}">${inline(part.label || part.href)}</a>`;
    else if (part.url) html += `<a href="${escapeHtml(part.url)}">${escapeHtml(part.url)}</a>`;
    else if (part.strong) html += `<strong>${inline(part.strong)}</strong>`;
    else if (part.gone) html += `<s>${inline(part.gone)}</s>`;
    else if (part.em) html += `<em>${inline(part.em)}</em>`;
    else html += escapeHtml(match[0]);
  }
  return html + escapeHtml(text.slice(last));
}

const paragraph = (lines: readonly string[]) => {
  const text = lines.map((line, i) =>
    i < lines.length - 1 && /( {2,}|\\)$/.test(line) ? line.trim().replace(/\\$/, "") + BREAK : line.trim(),
  );
  return `<p>${inline(text.join(" ")).replaceAll(`${BREAK} `, "<br>")}</p>`;
};

const row = (tag: "th" | "td", line: string) =>
  `<tr>${splitTableRow(line)
    .map((cell) => `<${tag}>${inline(cell)}</${tag}>`)
    .join("")}</tr>`;

/** One list, and what is indented under its items. */
function list(lines: readonly string[], start: number): { html: string; next: number } {
  const first = ITEM.exec(lines[start]!)!;
  const ordered = first[3] !== undefined;
  const depth = first[1]!.length;
  const items: string[][] = [];
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const item = ITEM.exec(line);
    const indent = line.length - line.trimStart().length;
    if (item && item[1]!.length <= depth + 1) {
      if (item[1]!.length < depth || (item[3] !== undefined) !== ordered || DIVIDER.test(line)) break;
      items.push([line.slice(item[0].length)]);
      continue;
    }
    if (!line.trim()) {
      // Blank lines end the list, unless what follows them still belongs to it.
      let next = i + 1;
      while (next < lines.length && !lines[next]!.trim()) next++;
      const following = lines[next];
      const more = following !== undefined && (/^ {2}/.test(following.slice(depth)) || ITEM.test(following));
      if (!more) break;
      for (let blank = i; blank < next; blank++) items.at(-1)!.push("");
      i = next - 1;
      continue;
    }
    if (indent < depth + 2 && startsBlock(lines, i)) break;
    items.at(-1)!.push(line.slice(Math.min(indent, first[0].length)));
  }
  const tag = ordered ? "ol" : "ul";
  const from = ordered && Number(first[3]) > 1 ? ` start="${Number(first[3])}"` : "";
  return { html: `<${tag}${from}>${items.map((item) => `<li>${blocks(item)}</li>`).join("")}</${tag}>`, next: i };
}

function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index]!;
  return [FENCE, HEADING, DIVIDER, QUOTE, ITEM].some((block) => block.test(line)) || startsTable(lines, index);
}

function blocks(lines: readonly string[]): string {
  let html = "";
  let i = 0;
  /** Lines from here on for as long as `belongs` says so. */
  const take = (belongs: (line: string, index: number) => boolean) => {
    const from = i;
    while (i < lines.length && belongs(lines[i]!, i)) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    const heading = HEADING.exec(line);
    if (!line.trim()) {
      i++;
    } else if (fence) {
      const end = fenceEnd(lines, i, fence[1]!);
      const code = lines.slice(i + 1, end < 0 ? undefined : end).join("\n");
      const language = fence[2] ? ` class="language-${fence[2].toLowerCase()}"` : "";
      html += `<pre><code${language}>${escapeHtml(code)}</code></pre>`;
      i = end < 0 ? lines.length : end + 1;
    } else if (heading) {
      const level = heading[1]!.length;
      html += `<h${level}>${inline(heading[2]!)}</h${level}>`;
      i++;
    } else if (DIVIDER.test(line)) {
      html += "<hr>";
      i++;
    } else if (QUOTE.test(line)) {
      html += `<blockquote>${blocks(take((next) => QUOTE.test(next)).map((next) => next.replace(/^ {0,3}> ?/, "")))}</blockquote>`;
    } else if (startsTable(lines, i)) {
      const [header, , ...rows] = take((next) => next.includes("|"));
      html += `<table>${row("th", header!)}${rows.map((next) => row("td", next)).join("")}</table>`;
    } else if (ITEM.test(line)) {
      const { html: items, next } = list(lines, i);
      html += items;
      i = next;
    } else {
      const from = i;
      html += paragraph(take((next, index) => next.trim() !== "" && (index === from || !startsBlock(lines, index))));
    }
  }
  return html;
}

export function markdownToHtml(text: string): string {
  return blocks(toLines(text));
}
