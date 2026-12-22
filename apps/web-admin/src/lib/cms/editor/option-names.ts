import type { RevisionNames } from "@/lib/cms/revisions/names";
import type { TheirVersion } from "@/types/cms";

interface Option {
  id: string;
  label: string;
}

const byId = (options: readonly Option[]) => Object.fromEntries(options.map(({ id, label }) => [id, label]));

/** What the editor's lists call things, the way a comparison looks them up. */
export function optionNames(lists: Record<"authors" | "categories" | "tags" | "related", readonly Option[]>): RevisionNames {
  return { author: byId(lists.authors), category: byId(lists.categories), tag: byId(lists.tags), post: byId(lists.related) };
}

/** The tag list with the ones someone else made since the page was opened. */
export function withNewTags<T extends Option>(tags: T[], theirs: Pick<TheirVersion, "names">): (T | Option)[] {
  const known = new Set(tags.map((tag) => tag.id));
  const made = Object.entries(theirs.names.tag ?? {}).filter(([id]) => !known.has(id));
  if (made.length === 0) return tags;
  return [...tags, ...made.map(([id, label]) => ({ id, label }))].sort((a, b) => a.label.localeCompare(b.label));
}
