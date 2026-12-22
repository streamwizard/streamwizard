import { MAX_SLUG_LENGTH } from "../slug";
import { LIMITS, type ContentDraft } from "./content-draft";

// Every field of a draft: what it is called, where it is and how long it can
// be. The editor, the publish checks and the comparison of two versions all
// read this table, so a field has one name everywhere. Pure.

/** The tab beside the text that a field is on. */
export type FieldTab = "details" | "seo" | "guide";

/** The section title isn't a field of the draft itself: every section of a guide has one. */
export type FieldName = keyof ContentDraft | "sectionTitle";

export interface FieldInfo {
  label: string;
  /** Null: it is in the writing column. */
  tab: FieldTab | null;
  /** The most characters it can have when the post goes live. In a list: of each item. */
  limit?: number;
}

/** A new field doesn't compile until it's here. */
export const DRAFT_FIELDS = {
  title: { label: "Title", tab: null, limit: LIMITS.title },
  summary: { label: "Summary", tab: null, limit: LIMITS.summary },
  body: { label: "Body", tab: null },
  sections: { label: "Sections", tab: null },
  sectionTitle: { label: "Section title", tab: null, limit: LIMITS.sectionTitle },
  slug: { label: "Slug", tab: "details", limit: MAX_SLUG_LENGTH },
  excerpt: { label: "Excerpt", tab: "details", limit: LIMITS.excerpt },
  coverAssetId: { label: "Cover image", tab: "details" },
  authorIds: { label: "Authors", tab: "details" },
  categoryIds: { label: "Categories", tab: "details" },
  primaryCategoryId: { label: "Primary category", tab: "details" },
  tagIds: { label: "Tags", tab: "details" },
  relatedIds: { label: "Related posts", tab: "details" },
  isFeatured: { label: "Featured", tab: "details" },
  pinnedRank: { label: "Pin position", tab: "details" },
  commentsEnabled: { label: "Reader comments", tab: "details" },
  seoTitle: { label: "SEO title", tab: "seo", limit: LIMITS.seoTitle },
  seoDescription: { label: "Meta description", tab: "seo", limit: LIMITS.seoDescription },
  ogAssetId: { label: "Social image", tab: "seo" },
  canonicalUrl: { label: "Canonical URL", tab: "seo" },
  noindex: { label: "Hide from search engines", tab: "seo" },
  difficulty: { label: "Difficulty", tab: "guide" },
  estimatedMinutes: { label: "Time to complete (minutes)", tab: "guide" },
  prerequisites: { label: "Before you start", tab: "guide", limit: LIMITS.prerequisite },
} as const satisfies Record<FieldName, FieldInfo>;

/** A field in the middle of a sentence: "the title", "the SEO title". */
export function fieldInSentence(field: FieldName): string {
  return `the ${DRAFT_FIELDS[field].label.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase())}`;
}
