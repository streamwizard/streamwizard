import { expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { checkRow } from "./check-row";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";
import { FIXTURE_ID, linkDoc, readyRow } from "./post.fixture";

const cover = { id: FIXTURE_ID, alt: "OBS", is_decorative: false };

const clientFor = (post: unknown, tables: Partial<CmsLinkTables>) =>
  fakeCmsLinks(() => ({
    cms_content: [post as Record<string, unknown>],
    cms_content_published: [],
    cms_slug_redirects: [],
    cms_assets: [cover],
    ...tables,
  })) as unknown as SupabaseClient<Database>;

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
