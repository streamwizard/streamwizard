import type { Doc } from "../doc";
import type { ContentDraft } from "../draft/content-draft";
import type { EditorRow } from "../draft/draft-row";

// For tests: a post that passes every publish check, as a draft and as the row it is read from.

export const FIXTURE_ID = "11111111-1111-4111-8111-111111111111";

export function emptyDoc(): Doc {
  return { type: "doc", content: [] };
}

/** One paragraph per link. */
export function linkDoc(...links: [text: string, href: string][]): Doc {
  return {
    type: "doc",
    content: links.map(([text, href]) => ({
      type: "paragraph",
      content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }],
    })),
  };
}

export function readyDraft(overrides: Partial<ContentDraft> = {}): ContentDraft {
  return {
    title: "Set up OBS",
    slug: "set-up-obs",
    excerpt: "Everything you need to get OBS streaming to Twitch in fifteen minutes.",
    summary: "Install OBS, add a scene, connect Twitch.",
    coverAssetId: FIXTURE_ID,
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
    difficulty: "beginner",
    estimatedMinutes: 15,
    prerequisites: [],
    sections: [{ id: FIXTURE_ID, title: "Install", anchor: null, body: emptyDoc() }],
    authorIds: [FIXTURE_ID],
    categoryIds: [FIXTURE_ID],
    tagIds: [],
    relatedIds: [],
    ...overrides,
  };
}

/** Holds what the checks read, not every column. */
export function readyRow(overrides: Record<string, unknown> = {}): EditorRow {
  const row = {
    id: FIXTURE_ID,
    type: "blog",
    status: "draft",
    title: "Set up OBS",
    slug: "set-up-obs",
    excerpt: "Everything you need to get OBS streaming to Twitch in fifteen minutes.",
    summary: "Install OBS, add a scene, connect Twitch.",
    body: emptyDoc(),
    cover_asset_id: FIXTURE_ID,
    og_asset_id: null,
    canonical_url: null,
    deleted_at: null,
    lock_version: 4,
    updated_at: "2026-12-22T09:00:00.123456+00:00",
    prerequisites: [],
    sections: [],
    credits: [{ author_id: FIXTURE_ID, position: 0 }],
    categories: [{ category_id: FIXTURE_ID }],
    tags: [],
    related: [],
    published: null,
    ...overrides,
  };
  return row as unknown as EditorRow;
}
