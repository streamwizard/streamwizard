import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import type { ContentType } from "@repo/cms";
import {
  LIMITS,
  canonicalProblem,
  isPlaceholderSlug,
  type ContentDraft,
  type Difficulty,
  type DraftSection,
} from "@repo/cms/draft/content-draft";
import {
  deriveDraft,
  emptyDoc,
  emptyDraft,
  placeholderSlug,
  slugForTitle,
  type DerivedDraft,
} from "@repo/cms/draft/derive-draft";

// The editor's draft of a post, guide or challenge: what a save accepts and
// how the title, slug and sections change. Pure.

// The shape, the limits and what the database stores of it live in @repo/cms:
// the publish checks and rest-api need them too.
export {
  LIMITS,
  canonicalProblem,
  deriveDraft,
  emptyDoc,
  emptyDraft,
  isPlaceholderSlug,
  placeholderSlug,
  slugForTitle,
};
export type { ContentDraft, ContentType, DerivedDraft, Difficulty, DraftSection };

export const DIFFICULTIES: Record<Difficulty, string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

/**
 * How a save treats the version it replaces: "autosave" keeps it when it would
 * be a loss (the rules are in cms_save_draft), "restore" always keeps it,
 * "manual" ("Save version") also stores the new text as a version, "resolved"
 * keeps nothing: it follows a choice in a conflict, which kept both sides.
 */
export const DRAFT_SAVE_KINDS = ["autosave", "manual", "restore", "resolved"] as const;
export type DraftSaveKind = (typeof DRAFT_SAVE_KINDS)[number];

/** The most a draft stores in one field, and in one list. Only there to stop runaway input. */
const DRAFT_FIELD_MAX = 10_000;
const DRAFT_LIST_MAX = 500;

const uuid = guidSchema;
const text = z.string().max(DRAFT_FIELD_MAX, "One of the fields has over 10,000 characters. Shorten it to save.");

/**
 * What the save action accepts: a draft with a bad slug or a title that is too
 * long still saves, and publishReadiness says what to fix before it goes live.
 * Bodies are checked by sanitizeDoc, not here.
 * A challenge's fields aren't on the draft: they come from its body's blocks.
 * Drafts parked before that still carry a `challenge` key, which is dropped.
 */
export const draftSchema = z.object({
  title: text,
  slug: text,
  excerpt: text,
  summary: text,
  coverAssetId: uuid.nullable(),
  body: z.unknown(),
  seoTitle: text,
  seoDescription: text,
  ogAssetId: uuid.nullable(),
  canonicalUrl: text,
  noindex: z.boolean(),
  primaryCategoryId: uuid.nullable(),
  isFeatured: z.boolean(),
  pinnedRank: z.number().int().min(0).max(LIMITS.pinnedRank).nullable(),
  commentsEnabled: z.boolean(),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]).nullable(),
  estimatedMinutes: z.number().int().min(1).max(LIMITS.estimatedMinutes).nullable(),
  prerequisites: z.array(text).max(DRAFT_LIST_MAX),
  sections: z
    .array(z.object({ id: uuid, title: text, anchor: z.string().max(80).nullable(), body: z.unknown() }))
    .max(DRAFT_LIST_MAX),
  authorIds: z.array(uuid).max(10),
  categoryIds: z.array(uuid).max(10),
  tagIds: z.array(uuid).max(30),
  relatedIds: z.array(uuid).max(10),
});

/**
 * One section changed. Takes only what changed, so a new title and a new text
 * that arrive together (find and replace) both stay.
 */
export function changeSection(
  sections: DraftSection[],
  id: string,
  change: Partial<Pick<DraftSection, "title" | "body">>,
): DraftSection[] {
  return sections.map((section) => (section.id === id ? { ...section, ...change } : section));
}

/** The draft without its texts, so writing doesn't change it. */
export type DraftDetails = Omit<ContentDraft, "body" | "sections">;

export function draftDetails(draft: ContentDraft): DraftDetails {
  const details: DraftDetails & Partial<ContentDraft> = { ...draft };
  delete details.body;
  delete details.sections;
  return details;
}

const COPY_SUFFIX = " (copy)";

/** A duplicate's title: always within the limit, and still empty for a post without one. */
export function copyTitle(title: string): string {
  const base = title.trim();
  if (!base) return "";
  const room = LIMITS.title - COPY_SUFFIX.length;
  // Not half an emoji at the cut.
  return `${base.slice(0, room).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}${COPY_SUFFIX}`;
}

/**
 * The slug after a title change. It follows the title until someone sets it by
 * hand, or until the post has been on the site: people have that address, also
 * while the post is off it.
 */
export function slugAfterTitle(draft: Pick<ContentDraft, "title" | "slug">, title: string, wasPublic: boolean): string {
  const automatic = isPlaceholderSlug(draft.slug) || draft.slug === slugForTitle(draft.title, draft.slug);
  return automatic && !wasPublic ? slugForTitle(title, draft.slug) : draft.slug;
}

/** A whole number typed into a number input: at least 1, at most `max`, null when empty. */
export function wholeNumber(value: string, max: number): number | null {
  return value ? Math.min(max, Math.max(1, Number.parseInt(value, 10) || 1)) : null;
}
