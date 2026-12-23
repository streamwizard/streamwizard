import { beforeEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";
import { loadLinkTargets } from "./load-link-targets";

let tables: CmsLinkTables;
let queries: string[] = [];

const client = fakeCmsLinks(
  () => tables,
  (table) => void queries.push(table),
) as unknown as SupabaseClient<Database>;
let host: string | null = "site.test";
const load = (hrefs: string[]) => loadLinkTargets(client, host, hrefs);

const LIVE = "aaaaaaaa-0000-4000-8000-000000000001";
const DRAFT = "bbbbbbbb-0000-4000-8000-000000000002";

const post = (id: string, slug: string, status = "draft", deleted_at: string | null = null) => ({
  id,
  type: "guide",
  slug,
  title: `Post ${id}`,
  status,
  deleted_at,
});

beforeEach(() => {
  queries = [];
  host = "site.test";
  tables = {
    cms_content: [
      post("live", "live", "published"),
      post("moved", "new", "published"),
      post("renamed", "not-yet", "published"),
      post("draft", "draft"),
      post("scheduled", "scheduled", "scheduled"),
      post("archived", "archived", "archived"),
      post("trashed", "trashed", "draft", "2026-12-01T00:00:00Z"),
      post("gone", "gone-new", "draft"),
    ],
    cms_content_published: [
      { content_id: "live", type: "guide", slug: "live" },
      { content_id: "moved", type: "guide", slug: "new" },
      { content_id: "renamed", type: "guide", slug: "still-here" },
    ],
    cms_slug_redirects: [
      { type: "guide", old_slug: "old", content_id: "moved" },
      { type: "guide", old_slug: "gone-old", content_id: "gone" },
    ],
  };
});

const state = async (href: string) => (await load([href]))[href];

describe("loadLinkTargets", () => {
  test("tells a live post, an old address, a post that is off the site and nothing apart", async () => {
    expect(await state("/guides/live#audio")).toEqual({ state: "live", path: "/guides/live", postId: "live" });
    expect(await state("/guides/old")).toEqual({
      state: "moved",
      path: "/guides/old",
      postId: "moved",
      title: "Post moved",
      to: "/guides/new",
    });
    expect(await state("/guides/nothing")).toEqual({ state: "missing", path: "/guides/nothing" });
    expect(await state("/guides/Not%20A%20Slug")).toMatchObject({ state: "missing" });
    // The same slug as another type of post is another address.
    expect(await state("/blog/live")).toMatchObject({ state: "missing" });
  });

  test.each([
    ["draft", "draft"],
    ["scheduled", "scheduled"],
    ["archived", "archived"],
    ["trashed", "trashed"],
    ["not-yet", "renamed"],
    ["gone-old", "draft"],
  ])("/guides/%s is off the site: %s", async (slug, reason) => {
    expect(await state(`/guides/${slug}`)).toMatchObject({ state: "off", reason });
  });

  test("a draft with the slug of a post in the trash explains the link", async () => {
    tables.cms_content.unshift(post("older", "draft", "draft", "2026-12-01T00:00:00Z"));
    expect(await state("/guides/draft")).toMatchObject({ title: "Post draft", reason: "draft" });
  });

  test("a post by its id: where it lives now, whatever is at the stored address", async () => {
    tables.cms_content.push(post(LIVE, "next", "published"), post(DRAFT, "not-out"));
    tables.cms_content_published.push({ content_id: LIVE, type: "guide", slug: "current" });
    const link = (postId: string, href: string) => state(`${postId} ${href}`);

    expect(await link(LIVE, "/guides/live#audio")).toEqual({ state: "live", path: "/guides/current", postId: LIVE });
    expect(await link(LIVE, "/guides/nothing")).toMatchObject({ state: "live", path: "/guides/current" });
    // Not live: readers get what the address gives them, and the link stays that post's.
    expect(await link(DRAFT, "/guides/live")).toEqual({ state: "live", path: "/guides/live", postId: DRAFT });
    expect(await link(DRAFT, "/guides/old")).toMatchObject({ state: "moved", to: "/guides/new", postId: DRAFT });
    expect(await link(DRAFT, "/guides/nothing")).toEqual({
      state: "off",
      path: "/guides/not-out",
      postId: DRAFT,
      title: `Post ${DRAFT}`,
      reason: "draft",
    });
    // Nobody's id: only the address counts.
    const nobody = "cccccccc-0000-4000-8000-000000000003";
    expect(await link(nobody, "/guides/nothing")).toEqual({ state: "missing", path: "/guides/nothing" });
    expect(await link(nobody, "/guides/live")).toMatchObject({ state: "live", postId: "live" });
  });

  test("an address two posts could mean is nobody's yet, unless one of them is in the trash", async () => {
    tables.cms_content.push(post("other", "draft"), post("bin", "archived", "draft", "2026-12-01T00:00:00Z"));
    expect((await state("/guides/draft"))?.postId).toBeUndefined();
    expect((await state("/guides/archived"))?.postId).toBe("archived");
  });

  test("a full address counts on our own site only", async () => {
    const [ours, other] = ["https://site.test/guides/draft", "https://other.test/guides/draft"];
    expect(Object.keys(await load([ours, other, "/pricing"]))).toEqual([ours]);
    host = null;
    expect(await load([ours])).toEqual({});
  });

  test("no links, no queries; many links go in parts and all come back", async () => {
    await load(["/pricing"]);
    expect(queries).toEqual([]);
    const many = Array.from({ length: 120 }, (_, index) => `/guides/nothing-${index}`);
    expect(Object.keys(await load(many))).toHaveLength(120);
    expect(queries.filter((table) => table === "cms_content_published")).toHaveLength(3);
  });
});
