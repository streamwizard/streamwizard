import { z } from "zod";
import type { ContentDraft } from "@/lib/cms/draft";
import { withNewTags } from "@/lib/cms/editor/option-names";

// Someone can delete a tag, a category or an image while a post that uses it
// is open. The save leaves it out and says so; this takes it out of the open
// draft too, and puts it into words. A tag that was merged into another one is
// replaced by that one.

const ids = z.array(z.string()).default([]);

/** `left_out` as cms_save_draft returns it: each key only when something was left out or replaced. */
export const leftOutSchema = z
  .object({
    author_ids: ids,
    category_ids: ids,
    tag_ids: ids,
    related_ids: ids,
    image_ids: ids,
    /** The tag `from` is gone; the post has the tag `id` now. */
    merged_tags: z.array(z.object({ from: z.string(), id: z.string(), name: z.string() })).default([]),
  })
  .transform((value) => ({
    authors: value.author_ids,
    categories: value.category_ids,
    tags: value.tag_ids,
    related: value.related_ids,
    images: value.image_ids,
    mergedTags: value.merged_tags,
  }));

export type LeftOut = z.output<typeof leftOutSchema>;

type Option = { id: string; label: string };

/** The names the editor knows these ids by. */
export type LeftOutNames = Record<"authors" | "categories" | "tags" | "related", readonly Option[]>;

/** Tag ids with every merged tag as the one it went into, each once. The same array when none was merged. */
function followMerges(tagIds: string[], merged: LeftOut["mergedTags"]): string[] {
  const now = new Map(merged.map((tag) => [tag.from, tag.id]));
  return tagIds.some((id) => now.has(id)) ? [...new Set(tagIds.map((id) => now.get(id) ?? id))] : tagIds;
}

/** The tags to pick from, without the merged ones and with the ones they went into. The same array when none was merged. */
export function withoutMergedTags<T extends Option>(tags: T[], merged: LeftOut["mergedTags"]): (T | Option)[] {
  if (merged.length === 0) return tags;
  const gone = new Set(merged.map((tag) => tag.from));
  const names = Object.fromEntries(merged.map((tag) => [tag.id, tag.name]));
  return withNewTags(tags.filter((tag) => !gone.has(tag.id)), { names: { tag: names } });
}

/** The draft without what was left out. The same object when there is nothing to change. */
export function withoutLeftOut(draft: ContentDraft, leftOut: LeftOut): ContentDraft {
  const keep = (list: string[], gone: string[]) =>
    list.some((id) => gone.includes(id)) ? list.filter((id) => !gone.includes(id)) : list;
  const keepOne = (id: string | null, gone: string[]) => (id !== null && gone.includes(id) ? null : id);
  const next: ContentDraft = {
    ...draft,
    authorIds: keep(draft.authorIds, leftOut.authors),
    categoryIds: keep(draft.categoryIds, leftOut.categories),
    primaryCategoryId: keepOne(draft.primaryCategoryId, leftOut.categories),
    tagIds: keep(followMerges(draft.tagIds, leftOut.mergedTags), leftOut.tags),
    relatedIds: keep(draft.relatedIds, leftOut.related),
    coverAssetId: keepOne(draft.coverAssetId, leftOut.images),
    ogAssetId: keepOne(draft.ogAssetId, leftOut.images),
  };
  return (Object.keys(next) as (keyof ContentDraft)[]).every((key) => next[key] === draft[key]) ? draft : next;
}

/**
 * One sentence per thing that was left out of `draft`. An image in the text
 * can't be taken out for them, so every save finds it again: `told` keeps
 * that to one time per image.
 */
export function leftOutMessages(
  draft: ContentDraft,
  leftOut: LeftOut,
  names: LeftOutNames,
  told: Set<string>,
): string[] {
  const nameOf = (kind: string, id: string, options: readonly Option[]) => {
    const label = options.find((option) => option.id === id)?.label;
    return label ? `The ${kind} ${label}` : `A ${kind}`;
  };
  const named = (kind: string, gone: string[], options: readonly Option[]) =>
    gone.map((id) => `${nameOf(kind, id, options)} was deleted, so it's off this post.`);
  const messages = [
    ...named("author", leftOut.authors, names.authors),
    ...named("category", leftOut.categories, names.categories),
    ...named("tag", leftOut.tags, names.tags),
    ...leftOut.mergedTags.map(({ from, name }) => `${nameOf("tag", from, names.tags)} was merged into ${name}, so this post has ${name} now.`),
    ...named("related post", leftOut.related, names.related),
  ];
  for (const id of leftOut.images) {
    if (id === draft.coverAssetId) messages.push("The cover image was deleted, so it's off this post. Pick another one.");
    if (id === draft.ogAssetId) messages.push("The social image was deleted, so it's off this post.");
    if (id === draft.coverAssetId || id === draft.ogAssetId || told.has(id)) continue;
    told.add(id);
    messages.push("An image in the text was deleted. Replace it or take it out before you publish.");
  }
  return messages;
}
