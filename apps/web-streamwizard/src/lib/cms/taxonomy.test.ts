import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { PublishedRow } from "./published";

// Deleting an author hides their profile, not the credit on their posts. The
// fake database below answers like the real one: visitors get live authors
// only, the service role also gets the deleted ones.

process.env.SUPABASE_URL ??= "https://db.example";
process.env.SUPABASE_PUBLIC_KEY ??= "test-public-key";

const SERVICE_KEY = "test-service-key";
// Both clients under test are real ones; only the key and the answers are fake.
const realAdmin = await import("@repo/supabase/next/admin");
const serviceClient = createClient(process.env.SUPABASE_URL, SERVICE_KEY);
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: serviceClient }));

const { loadPublicTaxonomy } = await import("./taxonomy");
const { toArticle, toCard } = await import("./published");
const { articleSchema } = await import("./article-schema");

const LIVE = "33333333-3333-4333-8333-333333333331";
const DELETED = "33333333-3333-4333-8333-333333333332";
const TAG = "66666666-6666-4666-8666-666666666666";

const AUTHORS = [
  {
    id: LIVE,
    slug: "jochem",
    name: "Jochem",
    role_title: "Founder",
    bio: "Builds things.",
    social_links: { twitch: "https://twitch.tv/jochemwhite" },
    avatar: { key: "cms/jochem.png", width: 64, height: 64 },
    old: [{ old_slug: "jw" }],
    deleted_at: null,
  },
  {
    id: DELETED,
    slug: "sam",
    name: "Sam",
    role_title: "Guest writer",
    bio: "Used to write here.",
    social_links: { website: "https://sam.example" },
    avatar: { key: "cms/sam.png", focus_x: 50, focus_y: 0 },
    deleted_at: "2026-12-01T10:00:00Z",
  },
];

let authorReads: { service: boolean; columns: string }[] = [];

function answer(url: URL, key: string | null): unknown[] {
  const table = url.pathname.split("/").pop();
  if (table === "cms_tags") return [{ id: TAG, slug: "alerts", name: "Alerts" }];
  if (table !== "cms_authors") return [];
  const service = key === SERVICE_KEY;
  authorReads.push({ service, columns: url.searchParams.get("select") ?? "" });
  const filter = url.searchParams.get("deleted_at");
  return AUTHORS.filter(
    (author) =>
      (service || author.deleted_at === null) &&
      (filter !== "is.null" || author.deleted_at === null) &&
      (filter !== "not.is.null" || author.deleted_at !== null),
  );
}

beforeAll(() => {
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    return Response.json(answer(new URL(request.url), request.headers.get("apikey")));
  };
  spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch);
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  authorReads = [];
});

const imageUrl = (key: string) => `https://cdn.example/${key}`;
const absoluteUrl = (path: string) => new URL(path, "https://streamwizard.org").toString();

const post = (authorIds: string[]): PublishedRow => ({
  content_id: "77777777-7777-4777-8777-777777777777",
  type: "blog",
  slug: "launch",
  title: "Launch",
  excerpt: null,
  summary: null,
  cover: null,
  og_image: null,
  body: { type: "doc", content: [] },
  sections: [],
  assets: {},
  word_count: 1,
  reading_time_minutes: 1,
  seo_title: null,
  seo_description: null,
  canonical_url: null,
  noindex: false,
  difficulty: null,
  estimated_minutes: null,
  prerequisites: [],
  author_ids: authorIds,
  category_ids: [],
  tag_ids: [TAG],
  related_ids: [],
  primary_category_id: null,
  is_featured: false,
  pinned_rank: null,
  first_published_at: "2026-10-01T10:00:00.000Z",
  content_updated_at: "2026-10-05T10:00:00.000Z",
});

describe("a live post by a deleted author", () => {
  it("keeps the byline on the post and on its card", async () => {
    const taxonomy = await loadPublicTaxonomy();
    expect(toArticle(post([DELETED]), taxonomy, imageUrl).authors).toEqual([
      { name: "Sam", roleTitle: "Guest writer", avatarUrl: "https://cdn.example/cms/sam.png", avatarPosition: "50% 0%", path: null },
    ]);
    expect(toCard(post([DELETED]), taxonomy, imageUrl).authors).toEqual(["Sam"]);
  });

  it("keeps the order of the credits when a colleague is still there", async () => {
    const taxonomy = await loadPublicTaxonomy();
    expect(toArticle(post([DELETED, LIVE]), taxonomy, imageUrl).authors.map((author) => author.name)).toEqual([
      "Sam",
      "Jochem",
    ]);
  });

  it("names them as a Person in the structured data, without a page or profile links", async () => {
    const taxonomy = await loadPublicTaxonomy();
    expect(articleSchema(post([DELETED, LIVE]), taxonomy, { absoluteUrl, imageUrl }).author).toEqual([
      { "@type": "Person", name: "Sam" },
      {
        "@type": "Person",
        "@id": "https://streamwizard.org/authors/jochem#person",
        url: "https://streamwizard.org/authors/jochem",
        name: "Jochem",
        sameAs: ["https://twitch.tv/jochemwhite"],
      },
    ]);
  });
});

describe("loadPublicTaxonomy", () => {
  it("has the profile of an author, not of a deleted one", async () => {
    const { authors } = await loadPublicTaxonomy();
    expect(authors[LIVE]?.profile).toEqual({
      bio: "Builds things.",
      links: [{ key: "twitch", label: "Twitch", url: "https://twitch.tv/jochemwhite" }],
    });
    expect(authors[DELETED]?.profile).toBeUndefined();
    expect([authors[LIVE]?.oldSlugs, authors[DELETED]?.oldSlugs]).toEqual([["jw"], undefined]);
    expect(JSON.stringify(authors[DELETED])).not.toMatch(/Used to write|sam\.example/);
  });

  it("never asks for the account an author is linked to", async () => {
    await loadPublicTaxonomy();
    expect(authorReads.length).toBeGreaterThan(0);
    for (const { columns } of authorReads) expect(columns).not.toMatch(/user_id|\*/);
  });

  it("reads only byline columns with the service role", async () => {
    const taxonomy = await loadPublicTaxonomy();
    const reads = authorReads.filter((read) => read.service);
    expect(reads).toEqual([{ service: true, columns: "id,slug,name,role_title,avatar:cms_assets(key,focus_x,focus_y)" }]);
    expect(taxonomy.tags[TAG]).toEqual({ slug: "alerts", name: "Alerts" });
  });
});
