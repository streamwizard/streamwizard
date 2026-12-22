import { z } from "zod";
import { isPlaceholderSlug } from "@/lib/cms/draft";
import { leftOutSchema, type LeftOut } from "@/lib/cms/editor/left-out";

// Restoring a version brings back what was written. How the post was set up
// back then only comes back when someone ticks it, so it's listed first.

export const RESTORE_SETTINGS = [
  "slug",
  "canonical_url",
  "noindex",
  "is_featured",
  "pinned_rank",
  "comments_enabled",
] as const;
export type RestoreSetting = (typeof RESTORE_SETTINGS)[number];

const settingsSchema = z.object({
  slug: z.string(),
  canonical_url: z.string().nullable(),
  noindex: z.boolean(),
  is_featured: z.boolean(),
  pinned_rank: z.number().nullable(),
  comments_enabled: z.boolean(),
});
type Settings = z.output<typeof settingsSchema>;

// A setting that didn't exist yet back then comes out of the snapshot as null.
const thenSchema = z.object({
  slug: z.string().nullable(),
  canonical_url: z.string().nullable(),
  noindex: z.boolean().nullable(),
  is_featured: z.boolean().nullable(),
  pinned_rank: z.number().nullable(),
  comments_enabled: z.boolean().nullable(),
});

/** What bringing one back does, in words. */
const LABELS: { [K in RestoreSetting]: (value: Settings[K]) => string } = {
  slug: (slug) => `Address (${slug})`,
  canonical_url: (url) => (url ? `Canonical URL (${url})` : "No canonical URL"),
  noindex: (on) => (on ? "Hide from search engines" : "Show in search engines"),
  is_featured: (on) => (on ? "Featured" : "Not featured"),
  pinned_rank: (rank) => (rank === null ? "Not pinned" : `Pin position ${rank}`),
  comments_enabled: (on) => (on ? "Comments on" : "Comments off"),
};

export interface RestoreOption {
  key: RestoreSetting;
  label: string;
}

/** The settings of a version that differ from the ones the post has now. */
export function restoreOptions(rawThen: unknown, rawNow: unknown): RestoreOption[] {
  const then = thenSchema.parse(rawThen);
  const now = settingsSchema.parse(rawNow);
  const option = <K extends RestoreSetting>(key: K, value: Settings[K] | null): RestoreOption[] => {
    // Only these two can be empty. For the others null means the version doesn't say.
    const missing = value === null && key !== "canonical_url" && key !== "pinned_rank";
    return missing || value === now[key] ? [] : [{ key, label: LABELS[key](value as Settings[K]) }];
  };
  return [
    ...(then.slug && !isPlaceholderSlug(then.slug) ? option("slug", then.slug) : []),
    ...option("canonical_url", then.canonical_url),
    ...option("noindex", then.noindex),
    ...option("is_featured", then.is_featured),
    ...option("pinned_rank", then.pinned_rank),
    ...option("comments_enabled", then.comments_enabled),
  ];
}

/** What cms_restore_revision returns: the post's new version, and the parts it couldn't bring back. */
export const restoredSchema = z.object({
  lock_version: z.number(),
  left_out: leftOutSchema.optional(),
  slug_taken_by: z.string().nullish(),
});

const PARTS: [keyof LeftOut, one: string, more: string][] = [
  ["authors", "author", "authors"],
  ["categories", "category", "categories"],
  ["tags", "tag", "tags"],
  ["related", "related post", "related posts"],
  ["images", "image", "images"],
];

/** A sentence for each thing that didn't come back. */
export function restoreNotes(restored: z.output<typeof restoredSchema>): string[] {
  const notes: string[] = [];
  if (typeof restored.slug_taken_by === "string") {
    notes.push(`"${restored.slug_taken_by || "Untitled"}" has the old address now, so this post keeps its own.`);
  }
  const gone = PARTS.flatMap(([key, one, more]) => {
    const count = restored.left_out?.[key].length ?? 0;
    return count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];
  });
  if (gone.length > 0) notes.push(`Deleted since that version, so not brought back: ${gone.join(", ")}.`);
  return notes;
}
