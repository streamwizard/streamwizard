import type { Doc } from "../doc";

// The draft of a post, guide or challenge as the editor holds it, and what it
// may have when it goes live. Pure.

export type Difficulty = "beginner" | "intermediate" | "advanced";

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

/** Whether nobody gave the post a slug yet. */
export function isPlaceholderSlug(slug: string): boolean {
  return /^untitled-[0-9a-f]{8}$/.test(slug);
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
