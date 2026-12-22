import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { migrateDoc } from "@repo/cms";
import type { ContentDraft } from "@/lib/cms/draft";

// A version's snapshot is the row cms_content_snapshot copied, with the
// sections and the credits next to the columns. Read here into the same shape
// as the draft, so the two can be compared field by field.

const id = guidSchema.nullable();
const ids = z.array(guidSchema);
/** Empty text fields are stored as null. */
const text = z
  .string()
  .nullable()
  .transform((value) => value ?? "");
const body = z.unknown().transform((value) => migrateDoc(value).doc);

/** Every column a draft is made of. A version from before a column existed doesn't have it. */
const snapshotSchema = z
  .object({
    title: text,
    slug: text,
    excerpt: text,
    summary: text,
    cover_asset_id: id,
    body,
    seo_title: text,
    seo_description: text,
    og_asset_id: id,
    canonical_url: text,
    noindex: z.boolean(),
    primary_category_id: id,
    is_featured: z.boolean(),
    pinned_rank: z.number().nullable(),
    comments_enabled: z.boolean(),
    difficulty: z.enum(["beginner", "intermediate", "advanced"]).nullable(),
    estimated_minutes: z.number().nullable(),
    prerequisites: z.array(z.object({ text: z.string() }).transform((item) => item.text)),
    sections: z.array(z.object({ id: guidSchema, title: z.string(), anchor: z.string().nullable(), body })),
    author_ids: ids,
    category_ids: ids,
    tag_ids: ids,
    related_ids: ids,
  })
  .partial();
const wordsSchema = z.object({ word_count: z.number().catch(0) });

const DRAFT_KEYS = {
  title: "title",
  slug: "slug",
  excerpt: "excerpt",
  summary: "summary",
  cover_asset_id: "coverAssetId",
  body: "body",
  seo_title: "seoTitle",
  seo_description: "seoDescription",
  og_asset_id: "ogAssetId",
  canonical_url: "canonicalUrl",
  noindex: "noindex",
  primary_category_id: "primaryCategoryId",
  is_featured: "isFeatured",
  pinned_rank: "pinnedRank",
  comments_enabled: "commentsEnabled",
  difficulty: "difficulty",
  estimated_minutes: "estimatedMinutes",
  prerequisites: "prerequisites",
  sections: "sections",
  author_ids: "authorIds",
  category_ids: "categoryIds",
  tag_ids: "tagIds",
  related_ids: "relatedIds",
} satisfies Record<keyof z.infer<typeof snapshotSchema>, keyof ContentDraft>;

/** Worked out from the columns above on every save, so a difference in them is a difference there. */
const DERIVED = new Set(["body_text", "toc", "word_count", "reading_time_minutes", "challenge"]);

export interface RevisionContent {
  draft: ContentDraft;
  words: number;
  /** Columns that differ from the working copy's and that nothing above covers. */
  otherColumns: string[];
}

/**
 * The content of a version. What it doesn't have reads as it is in the draft
 * now, because restoring it leaves that alone.
 */
export function readSnapshot(snapshot: unknown, row: object, current: ContentDraft): RevisionContent {
  const parsed = snapshotSchema.parse(snapshot);
  const known = Object.entries(DRAFT_KEYS).flatMap(([column, key]) => {
    const value = parsed[column as keyof typeof DRAFT_KEYS];
    return value === undefined ? [] : [[key, value]];
  });
  const working = new Map(Object.entries(row));
  return {
    draft: { ...current, ...(Object.fromEntries(known) as Partial<ContentDraft>) },
    words: wordsSchema.parse(snapshot).word_count,
    otherColumns: Object.entries(snapshot as object)
      .filter(([column]) => !(column in DRAFT_KEYS) && !DERIVED.has(column) && working.has(column))
      .filter(([column, value]) => JSON.stringify(value) !== JSON.stringify(working.get(column)))
      .map(([column]) => column),
  };
}
