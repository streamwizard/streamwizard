import type { WorkflowVariable } from "@repo/workflows/definition/variables";

/**
 * "@" in a value field, like a mention in Discord: the text from the "@" to
 * the caret is the query, and the values are ranked against it as it grows.
 */

const MAX_QUERY = 30;

/** The "@query" that ends at the caret, or null when the caret isn't in one. */
export function mentionAt(textBeforeCaret: string): { start: number; query: string } | null {
  const at = textBeforeCaret.lastIndexOf("@");
  if (at < 0) return null;
  // Starts a word, so "me@mail" stays text.
  if (at > 0 && !/\s/.test(textBeforeCaret[at - 1] ?? "")) return null;
  const query = textBeforeCaret.slice(at + 1);
  // A space ends it: "Thanks @ " and "@someone hi" are plain text.
  if (query.length > MAX_QUERY || /\s/.test(query)) return null;
  return { start: at, query };
}

/** How well `query` matches `text`: higher is better, 0 is no match. Letters in order, word starts weigh most. */
function score(text: string, query: string): number {
  const t = text.toLowerCase();
  if (t.startsWith(query)) return 1000 - t.length;
  const word = t.split(/[\s'._-]+/).findIndex((w) => w.startsWith(query));
  if (word >= 0) return 800 - word * 10 - t.length;
  if (t.includes(query)) return 600 - t.indexOf(query);
  // Subsequence: "rnm" finds "Raider's name".
  let from = 0;
  for (const ch of query) {
    from = t.indexOf(ch, from);
    if (from < 0) return 0;
    from += 1;
  }
  return 200 - from;
}

/** The values matching the query, best first; all of them, in their usual order, for an empty query. */
export function rankValues(variables: readonly WorkflowVariable[], query: string): WorkflowVariable[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...variables];
  return variables
    .map((variable, index) => ({
      variable,
      index,
      score: Math.max(score(variable.label, q), score(variable.source, q) / 2),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.variable);
}
