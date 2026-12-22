import { expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { checkRow } from "./check-row";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";
import { FIXTURE_ID, linkDoc, readyRow } from "./post.fixture";

const cover = { id: FIXTURE_ID, alt: "OBS", is_decorative: false };

async function check(row: Record<string, unknown>, tables: Partial<CmsLinkTables> = {}) {
  const failed: unknown[] = [];
  const post = readyRow(row);
  const client = fakeCmsLinks(() => ({
    cms_content: [post as unknown as Record<string, unknown>],
    cms_content_published: [],
    cms_slug_redirects: [],
    cms_assets: [cover],
    ...tables,
  })) as unknown as SupabaseClient<Database>;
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
    { severity: "warning", message: "Couldn't check the links to other posts. You can still publish." },
  ]);
});
