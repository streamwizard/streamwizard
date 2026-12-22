// The tiny inline syntax of text typed into a challenge block's fields (a
// quick start step, a command description): `code`, [label](link) and
// {version}. Pure: returns parts, so a renderer never sets HTML. Links go
// through sanitizeHref like links in the body; a refused link stays text.

import { sanitizeHref } from "./doc";

export interface InlinePart {
  text: string;
  code?: true;
  href?: string;
}

const TOKEN = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Text split into plain, code and link parts. `vars` fills {name} placeholders first ({version}). */
export function inlineTextParts(text: string, vars: Record<string, string> = {}): InlinePart[] {
  const filled = text.replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of filled.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: filled.slice(last, index) });
    if (match[1] !== undefined) {
      parts.push({ text: match[1], code: true });
    } else {
      const href = sanitizeHref(match[3]);
      parts.push(href ? { text: match[2]!, href } : { text: match[0] });
    }
    last = index + match[0].length;
  }
  if (last < filled.length) parts.push({ text: filled.slice(last) });
  return parts;
}
