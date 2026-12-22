import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import {
  EMPTY_DOC,
  challengeFromDoc,
  extractText,
  pageOutline,
  readingStats,
  sanitizeDoc,
  slugify,
  stampAnchors,
  type ContentType,
  type Doc,
  type SanitizeIssue,
  type TocEntry,
} from "@repo/cms";

// The editor's draft of a post, guide or challenge, and how it turns into what the
// database stores. Pure: the editor uses it for the live reading time and
// table of contents, the save action uses it to build the cms_save_draft call.

export type { ContentType };
export type Difficulty = "beginner" | "intermediate" | "advanced";

export const DIFFICULTIES: Record<Difficulty, string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

export interface DraftSection {
  /** Made in the browser for a new section, so it stays the same across saves. */
  id: string;
  title: string;
  /** The anchor it already has on the page. Kept so renaming the section doesn't move its link. Null until it has a title. */
  anchor: string | null;
  body: Doc;
}

export interface ContentDraft {
  title: string;
  slug: string;
  excerpt: string;
  summary: string;
  coverAssetId: string | null;
  body: Doc;
  seoTitle: string;
  seoDescription: string;
  ogAssetId: string | null;
  canonicalUrl: string;
  noindex: boolean;
  primaryCategoryId: string | null;
  isFeatured: boolean;
  pinnedRank: number | null;
  commentsEnabled: boolean;
  difficulty: Difficulty | null;
  estimatedMinutes: number | null;
  prerequisites: string[];
  sections: DraftSection[];
  authorIds: string[];
  categoryIds: string[];
  tagIds: string[];
  relatedIds: string[];
}

/**
 * How a save treats the version it replaces: "autosave" keeps it when it would
 * be a loss (the rules are in cms_save_draft), "restore" always keeps it,
 * "manual" ("Save version") also stores the new text as a version.
 */
export const DRAFT_SAVE_KINDS = ["autosave", "manual", "restore"] as const;
export type DraftSaveKind = (typeof DRAFT_SAVE_KINDS)[number];

/** What a post may have when it goes live (cms_assert_publishable has the same numbers). A draft can go over. */
export const LIMITS = {
  title: 200,
  excerpt: 300,
  summary: 400,
  seoTitle: 120,
  seoDescription: 300,
  sectionTitle: 200,
  sections: 50,
  prerequisites: 20,
  prerequisite: 200,
  pinnedRank: 999,
  estimatedMinutes: 10_000,
} as const;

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

export function emptyDoc(): Doc {
  return { ...EMPTY_DOC, content: [] };
}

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

/** A draft with nothing in it: what a brand new post starts from. */
export function emptyDraft(): ContentDraft {
  return {
    title: "",
    slug: "",
    excerpt: "",
    summary: "",
    coverAssetId: null,
    body: emptyDoc(),
    seoTitle: "",
    seoDescription: "",
    ogAssetId: null,
    canonicalUrl: "",
    noindex: false,
    primaryCategoryId: null,
    isFeatured: false,
    pinnedRank: null,
    commentsEnabled: true,
    difficulty: null,
    estimatedMinutes: null,
    prerequisites: [],
    sections: [],
    authorIds: [],
    categoryIds: [],
    tagIds: [],
    relatedIds: [],
  };
}

export interface DerivedDraft {
  /** cms_content columns for cms_save_draft's p_fields. `challenge` only for challenges: other types keep theirs null. */
  fields: Record<string, unknown>;
  /** null for blog posts: they have no sections. */
  sections: { id: string; title: string; anchor: string; body: Doc; body_text: string }[] | null;
  toc: TocEntry[];
  words: number;
  minutes: number;
  /** What sanitizeDoc removed, per doc ("body" or the section index). */
  removed: { where: "body" | number; issues: SanitizeIssue[] }[];
}

const blankToNull = (value: string) => {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

/**
 * Cleans the bodies and works out everything stored alongside them. A guide's
 * table of contents is the intro's headings, then each section (as an H2)
 * followed by its own headings; anchors are unique across the whole page.
 */
export function deriveDraft(type: ContentType, draft: ContentDraft): DerivedDraft {
  const removed: DerivedDraft["removed"] = [];
  const body = sanitizeDoc(draft.body);
  if (body.issues.length) removed.push({ where: "body", issues: body.issues });

  const docs: Doc[] = [body.doc];
  let sections: DerivedDraft["sections"] = null;
  let cleanSections: { id: string; title: string; anchor: string | null; body: Doc }[] = [];
  if (type === "guide") {
    cleanSections = draft.sections.map((section, index) => {
      const clean = sanitizeDoc(section.body);
      if (clean.issues.length) removed.push({ where: index, issues: clean.issues });
      docs.push(clean.doc);
      return { id: section.id, title: section.title.trim(), anchor: section.anchor, body: clean.doc };
    });
  }
  // Stored with everything's anchor written down, so nothing added later can take one.
  const stamped = stampAnchors(body.doc, cleanSections);
  const { toc } = pageOutline(stamped.body, stamped.sections);
  if (type === "guide") {
    sections = stamped.sections.map((section) => ({ ...section, body_text: extractText(section.body) }));
  }

  const stats = readingStats(docs);
  const guide = type === "guide";

  return {
    fields: {
      title: draft.title.trim(),
      slug: draft.slug.trim(),
      excerpt: blankToNull(draft.excerpt),
      summary: blankToNull(draft.summary),
      cover_asset_id: draft.coverAssetId,
      body: stamped.body,
      body_text: extractText(body.doc),
      toc,
      word_count: stats.words,
      reading_time_minutes: stats.minutes,
      seo_title: blankToNull(draft.seoTitle),
      seo_description: blankToNull(draft.seoDescription),
      og_asset_id: draft.ogAssetId,
      canonical_url: blankToNull(draft.canonicalUrl),
      noindex: draft.noindex,
      // None picked, or the picked one was removed: the first one, as the editor's empty option says.
      primary_category_id:
        draft.categoryIds.find((id) => id === draft.primaryCategoryId) ?? draft.categoryIds[0] ?? null,
      is_featured: draft.isFeatured,
      pinned_rank: draft.pinnedRank,
      comments_enabled: draft.commentsEnabled,
      difficulty: guide ? draft.difficulty : null,
      estimated_minutes: guide ? draft.estimatedMinutes : null,
      prerequisites: guide
        ? draft.prerequisites
            .map((item) => item.trim())
            .filter(Boolean)
            .map((item) => ({ text: item }))
        : [],
      // Derived from the body's challenge blocks, like the toc and word count.
      ...(type === "challenge" ? { challenge: challengeFromDoc(body.doc) } : {}),
    },
    sections,
    toc,
    words: stats.words,
    minutes: stats.minutes,
    removed,
  };
}

/** A slug for a title, or a placeholder while there is no title yet. */
export function slugForTitle(title: string, fallback: string): string {
  return slugify(title) || fallback;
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

/** The slug a new post gets until it has a title. */
export function placeholderSlug(): string {
  return `untitled-${crypto.randomUUID().slice(0, 8)}`;
}

/** Whether nobody gave the post a slug yet. */
export function isPlaceholderSlug(slug: string): boolean {
  return /^untitled-[0-9a-f]{8}$/.test(slug);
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

/** The canonical URL must be https, if set at all. */
export function canonicalProblem(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    new URL(trimmed);
    return /^https:\/\/\S+$/.test(trimmed) ? null : "The canonical URL has to start with https://.";
  } catch {
    return "The canonical URL isn't a full URL.";
  }
}
