import { straightQuotes } from "@repo/cms/quotes";

/** What find and replace looks for. Null when nothing is typed. A curly and a straight quote are the same. */
export function findPattern(find: string, matchCase: boolean): RegExp | null {
  if (!find) return null;
  const literal = straightQuotes(find).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(literal.replace(/'/g, "['‘’]").replace(/"/g, '["“”]'), matchCase ? "g" : "gi");
}
