import { expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { checkPosts, checkRow } from "./check-row";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";
import { FIXTURE_ID, linkDoc, readyDraft, readyRow } from "./post.fixture";
import type { ReadinessItem } from "./readiness";

const cover = { id: FIXTURE_ID, alt: "OBS", is_decorative: false };

const clientFor = (post: unknown, tables: Partial<CmsLinkTables>, onQuery?: () => void) =>
  fakeCmsLinks(
    () => ({
      cms_content: [post as Record<string, unknown>],
      cms_content_published: [],
      cms_slug_redirects: [],
      cms_assets: [cover],
      ...tables,
    }),
    onQuery,
  ) as unknown as SupabaseClient<Database>;

async function check(row: Record<string, unknown>, tables: Partial<CmsLinkTables> = {}) {
  const failed: unknown[] = [];
  const post = readyRow(row);
  const client = clientFor(post, tables);
  const items = await checkRow(client, post, { siteHost: "site.test", onLinksFailed: (error) => failed.push(error) });
  return { errors: items.flatMap((item) => (item.severity === "error" ? [item.message] : [])), items, failed };
}

test("a complete post passes", async () => {
  expect(await check({})).toEqual({ errors: [], items: [], failed: [] });
});

test("looks up the cover, the slug and the links", async () => {
  const live = { content_id: "x", id: "x", type: "blog", slug: "set-up-obs", title: "First" };
  const { errors } = await check(
    { body: linkDoc(["alerts", "https://site.test/blog/other"]) },
    { cms_assets: [{ ...cover, alt: "" }], cms_content_published: [live] },
  );
  expect(errors).toEqual([
    'Already used by "First". You can keep writing, but pick another slug before you publish.',
    "The cover image needs alt text.",
    'The link "alerts" goes to a post that doesn\'t exist: /blog/other. Change the link or remove it.',
  ]);
});

test("a failed lookup of the links is passed on and comes back as a warning", async () => {
  const { failed, items } = await check({ body: linkDoc(["alerts", "/blog/other"]) }, { error: new Error("timeout") });
  expect(failed).toHaveLength(1);
  expect(items).toEqual([
    {
      code: "links_unchecked",
      severity: "warning",
      message: "Couldn't check the links to other posts. You can still publish.",
      place: null,
    },
  ]);
});

test("without someone to hear about the links, that lookup throws like the others", async () => {
  const post = readyRow({ body: linkDoc(["alerts", "/blog/other"]) });
  const client = clientFor(post, { error: new Error("timeout") });
  await expect(checkRow(client, post, { siteHost: null })).rejects.toThrow("timeout");
});

test("a cover that can't be read is a failed lookup, not a missing alt text", async () => {
  await expect(check({}, { broken: "cms_assets" })).rejects.toThrow("cms_assets is down");
});

test("many posts at once get what each of them gets alone, in as many lookups as one", async () => {
  const post = (id: string, type: "blog" | "guide", overrides: Parameters<typeof readyDraft>[0]) => ({
    id,
    type,
    draft: readyDraft({ sections: [], ...overrides }),
  });
  const posts = [
    post("a", "blog", { slug: "taken" }),
    // The same slug, as another type: free.
    post("b", "guide", { slug: "taken", sections: [{ id: "s", title: "One", anchor: null, body: linkDoc(["gone", "/blog/gone"]) }] }),
    post("c", "blog", { slug: "same" }),
    post("d", "blog", { slug: "same", coverAssetId: "no-alt", body: linkDoc(["live", "/blog/taken"]) }),
    post("e", "blog", { slug: "planned", coverAssetId: null }),
    post("f", "blog", { slug: "Not a slug" }),
  ];
  const tables = {
    cms_content: [
      { id: "c", type: "blog", slug: "same", title: "C", status: "draft", deleted_at: null },
      { id: "d", type: "blog", slug: "same", title: "D", status: "scheduled", deleted_at: null },
      { id: "x", type: "blog", title: "Moves", planned: { slug: "planned" }, "planned.snapshot->>slug": "planned" },
    ],
    cms_content_published: [{ id: "live", type: "blog", slug: "taken", title: "Live" }],
    cms_assets: [cover, { id: "no-alt", alt: "", is_decorative: false }],
  };
  let queries = 0;
  const client = clientFor(null, tables, () => queries++);
  const together = await checkPosts(client, posts, { siteHost: null });
  const asked = queries;
  const blocked = (items: ReadinessItem[] = []) => items.flatMap(({ code, severity }) => (severity === "error" ? [code] : []));
  expect([...together].map(([id, items]) => [id, blocked(items)])).toEqual([
    ["a", ["slug_taken"]],
    ["b", ["link_missing"]],
    ["c", ["slug_taken"]],
    ["d", ["cover_missing_alt"]],
    ["e", ["slug_taken", "cover_missing"]],
    ["f", ["slug_invalid"]],
  ]);
  for (const one of posts) {
    expect((await checkPosts(client, [one], { siteHost: null })).get(one.id)).toEqual(together.get(one.id)!);
  }

  queries = 0;
  await checkPosts(client, Array.from({ length: 5 }, () => posts).flat(), { siteHost: null });
  expect(queries).toBe(asked);
});
