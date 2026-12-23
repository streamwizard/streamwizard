import { withoutNewPostIds } from "@repo/cms";
import { deriveDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { withoutFiles } from "@/lib/cms/media/doc-images";

/** JSON with the keys in one order: Postgres doesn't keep the order a body was sent in. */
export function orderedJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  );
}

/** Whether two values are the same, apart from the post ids in links that a save filled in on one side. */
export function isSameStored(a: unknown, b: unknown): boolean {
  const [x, y] = withoutNewPostIds(a, b);
  return orderedJson(x) === orderedJson(y);
}

/** What a save would store for this draft. Categories and tags have no order there. */
function stored(type: ContentType, draft: ContentDraft) {
  const { fields, sections, removed } = deriveDraft(type, withoutFiles(draft));
  const parts = [
    fields,
    sections,
    draft.authorIds,
    draft.relatedIds,
    [...draft.categoryIds].sort(),
    [...draft.tagIds].sort(),
  ];
  return { parts, complete: removed.length === 0 };
}

/**
 * Whether saving `copy` over `server` would change nothing. False when this
 * version of the editor can't store all of the copy: it holds something the
 * comparison doesn't see.
 */
export function isSameDraft(type: ContentType, copy: ContentDraft, server: ContentDraft): boolean {
  const mine = stored(type, copy);
  return mine.complete && isSameStored(mine.parts, stored(type, server).parts);
}
