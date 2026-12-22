import { describe, expect, it } from "bun:test";
import { toPublishedRow, withDraftTaxonomy, type DraftRow } from "./draft-row";

// Rendering a whole draft like the live page is covered by preview.test.tsx.

const NOW = new Date("2026-12-22T09:00:00Z");
const AUTHOR = "b0000000-0000-4000-8000-000000000001";

const draft = (overrides: Partial<DraftRow> = {}): DraftRow => ({
  id: "e0000000-0000-4000-8000-000000000001",
  type: "blog",
  status: "draft",
  slug: "title",
  title: "Title",
  excerpt: null,
  summary: null,
  body: { type: "doc", content: [] },
  word_count: 1,
  reading_time_minutes: 1,
  difficulty: null,
  estimated_minutes: null,
  prerequisites: [],
  challenge: null,
  cover_asset_id: null,
  og_asset_id: null,
  seo_title: null,
  seo_description: null,
  canonical_url: null,
  noindex: false,
  is_featured: false,
  pinned_rank: null,
  primary_category_id: null,
  publish_at: null,
  first_published_at: null,
  content_updated_at: null,
  deleted_at: null,
  lock_version: 0,
  sections: [],
  credits: [],
  categories: [],
  tags: [],
  related: [],
  ...overrides,
});

const dates = (row: DraftRow) => {
  const { first_published_at, content_updated_at } = toPublishedRow(row, [], NOW);
  return [first_published_at, content_updated_at];
};

describe("the dates of a preview", () => {
  it("are today for a post that was never out", () => {
    expect(dates(draft())).toEqual([NOW.toISOString(), NOW.toISOString()]);
  });

  it("are the planned date for a scheduled post", () => {
    const publish_at = "2027-01-10T14:00:00+00:00";
    expect(dates(draft({ status: "scheduled", publish_at }))).toEqual([publish_at, publish_at]);
  });

  it("are the ones readers see for a post that was out before", () => {
    const shown = { first_published_at: "2026-10-01T10:00:00+00:00", content_updated_at: "2026-10-05T10:00:00+00:00" };
    expect(dates(draft({ status: "published", ...shown }))).toEqual(Object.values(shown));
  });
});

describe("withDraftTaxonomy", () => {
  it("shows a deleted author the way the site does: as it has them, or not at all", () => {
    const sam = { id: AUTHOR, slug: "sam", name: "Sam" };
    const author = { ...sam, role_title: null, avatar: null, deleted_at: NOW.toISOString() };
    const content = draft({ credits: [{ position: 0, author_id: AUTHOR, author }] });
    const known = { [AUTHOR]: { ...sam, name: "Sam on the site", roleTitle: null, avatarKey: null, sameAs: [] } };
    expect(withDraftTaxonomy({ authors: known, categories: {}, tags: {} }, content).authors).toEqual(known);
    expect(withDraftTaxonomy({ authors: {}, categories: {}, tags: {} }, content).authors).toEqual({});
  });

  it("takes an author from the draft without changing the site's copy", () => {
    const author = { id: AUTHOR, slug: "sam", name: "Sam", role_title: null, avatar: null, deleted_at: null };
    const site = { authors: {}, categories: {}, tags: {} };
    const { authors } = withDraftTaxonomy(site, draft({ credits: [{ position: 0, author_id: AUTHOR, author }] }));
    expect(authors).toMatchObject({ [AUTHOR]: { name: "Sam" } });
    expect(site.authors).toEqual({});
  });
});
