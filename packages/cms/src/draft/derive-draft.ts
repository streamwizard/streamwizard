import { challengeFromDoc } from "../challenge-blocks";
import { CONTENT_TYPES, type ContentType } from "../content-types";
import { EMPTY_DOC, sanitizeDoc, type Doc, type SanitizeIssue } from "../doc";
import { slugify } from "../slug";
import { extractText, readingStats } from "../text";
import { pageOutline, stampAnchors, type TocEntry } from "../toc";
import type { ContentDraft } from "./content-draft";

// How a draft turns into what the database stores. Pure: the editor uses it
// for the live reading time and table of contents, web-admin's save action and
// rest-api's drafts of an AI agent to build what they send to the database.

export function emptyDoc(): Doc {
  return { ...EMPTY_DOC, content: [] };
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
  /** cms_content columns for cms_save_draft's p_fields. `challenge` only for a type with challenge blocks: the others keep theirs null. */
  fields: Record<string, unknown>;
  /** null for a type without sections. */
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
  const { hasSections, hasChallengeBlocks } = CONTENT_TYPES[type];
  const removed: DerivedDraft["removed"] = [];
  const body = sanitizeDoc(draft.body);
  if (body.issues.length) removed.push({ where: "body", issues: body.issues });

  const docs: Doc[] = [body.doc];
  let sections: DerivedDraft["sections"] = null;
  let cleanSections: { id: string; title: string; anchor: string | null; body: Doc }[] = [];
  if (hasSections) {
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
  if (hasSections) {
    sections = stamped.sections.map((section) => ({ ...section, body_text: extractText(section.body) }));
  }

  const stats = readingStats(docs);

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
      difficulty: hasSections ? draft.difficulty : null,
      estimated_minutes: hasSections ? draft.estimatedMinutes : null,
      prerequisites: hasSections
        ? draft.prerequisites
            .map((item) => item.trim())
            .filter(Boolean)
            .map((item) => ({ text: item }))
        : [],
      // Derived from the body's challenge blocks, like the toc and word count.
      ...(hasChallengeBlocks ? { challenge: challengeFromDoc(body.doc) } : {}),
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

/** The slug a new post gets until it has a title. */
export function placeholderSlug(): string {
  return `untitled-${crypto.randomUUID().slice(0, 8)}`;
}
