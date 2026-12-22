import type { CmsMentionOption } from "@/types/cms";

// "@name" in a comment, for the box it's typed in and the server that reads
// it. A mention is plain text: who it means is looked up in the admin list
// when the comment is stored.

/** Names shown at once. The rest is a few more letters away. */
const MAX_MATCHES = 8;

const NAME_CHARACTER = "[\\p{L}\\p{N}_]";
const keyOf = (name: string) => name.toLowerCase();

/** The "@" being typed at the caret and what follows it, or null when there is none. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const typed = /(?:^|[^\p{L}\p{N}_@])@([^\s@]*)$/u.exec(text.slice(0, caret));
  if (!typed) return null;
  const query = typed[1]!;
  return { start: caret - query.length - 1, query };
}

/** Who a query could mean: names that start with it first. */
export function matchAdmins(admins: readonly CmsMentionOption[], query: string): CmsMentionOption[] {
  const wanted = keyOf(query);
  const rank = (admin: CmsMentionOption) => (keyOf(admin.name).startsWith(wanted) ? 0 : 1);
  return admins
    .filter((admin) => keyOf(admin.name).includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, MAX_MATCHES);
}

/**
 * The admins a comment mentions, by id. Only a whole name counts, and one that
 * two admins share means nobody: a guess could notify the wrong person.
 */
export function mentionedIn(body: string, admins: readonly CmsMentionOption[]): string[] {
  const named = admins.filter((admin) => admin.problem !== "shared-name");
  const idOf = new Map(named.map((admin) => [keyOf(admin.name), admin.id]));
  if (idOf.size === 0) return [];
  // The longest first, so "@Ann Marie" isn't read as "@Ann".
  const names = [...idOf.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  const mention = new RegExp(`(?<!${NAME_CHARACTER}|@)@(${names.join("|")})(?!-?${NAME_CHARACTER})`, "giu");
  const ids = [...body.matchAll(mention)].map((match) => idOf.get(keyOf(match[1]!)));
  return [...new Set(ids.filter((id) => id !== undefined))];
}
