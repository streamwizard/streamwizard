import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";

let tables: CmsLinkTables;
let queries: string[] = [];

const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeCmsLinks(
    () => tables,
    (table) => void queries.push(table),
  ),
}));
const realSentry = await import("@repo/sentry");
let reports: unknown[] = [];
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reports.push(error) }));
const host = spyOn(await import("./site-host"), "siteHost").mockImplementation(() => "site.test");
const { checkLinks, loadLinkTargets } = await import("./load-link-targets");

afterAll(() => {
  mock.restore();
});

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
  reports = [];
  host.mockImplementation(() => "site.test");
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

const state = async (href: string) => (await loadLinkTargets([href]))[href];

describe("loadLinkTargets", () => {
  test("tells a live post, an old address, a post that is off the site and nothing apart", async () => {
    expect(await state("/guides/live#audio")).toEqual({ state: "live", path: "/guides/live" });
    expect(await state("/guides/old")).toEqual({
      state: "moved",
      path: "/guides/old",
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

  test("a full address counts on our own site only", async () => {
    const [ours, other] = ["https://site.test/guides/draft", "https://other.test/guides/draft"];
    expect(Object.keys(await loadLinkTargets([ours, other, "/pricing"]))).toEqual([ours]);
    host.mockImplementation(() => null);
    expect(await loadLinkTargets([ours])).toEqual({});
  });

  test("no links, no queries; many links go in parts and all come back", async () => {
    await loadLinkTargets(["/pricing"]);
    expect(queries).toEqual([]);
    const many = Array.from({ length: 120 }, (_, index) => `/guides/nothing-${index}`);
    expect(Object.keys(await loadLinkTargets(many))).toHaveLength(120);
    expect(queries.filter((table) => table === "cms_content_published")).toHaveLength(3);
  });
});

describe("checkLinks", () => {
  test("a failed lookup is reported and comes back as null", async () => {
    tables.error = new Error("timeout");
    expect(await checkLinks(["/guides/live"])).toBeNull();
    expect(reports).toHaveLength(1);
  });
});
