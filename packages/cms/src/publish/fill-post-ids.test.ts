import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import { fillPostIds } from "./fill-post-ids";
import { fakeCmsLinks, type CmsLinkTables } from "./link-tables.fixture";
import { linkDoc, readyDraft } from "./post.fixture";

const LIVE = "aaaaaaaa-0000-4000-8000-000000000001";
const tables: CmsLinkTables = {
  cms_content: [{ id: LIVE, type: "guide", slug: "live", title: "Live", status: "published", deleted_at: null }],
  cms_content_published: [{ content_id: LIVE, type: "guide", slug: "live" }],
  cms_slug_redirects: [],
};

const draft = readyDraft({
  body: linkDoc(["ours", "https://site.test/guides/live#audio"], ["theirs", "https://other.test/guides/live"]),
  sections: [{ id: "s", title: "Step", anchor: null, body: linkDoc(["path", "/guides/live"], ["nothing", "/guides/x"]) }],
});
const run = (from: CmsLinkTables, onFailed: (error: unknown) => void) =>
  fillPostIds(fakeCmsLinks(() => from) as unknown as SupabaseClient<Database>, "site.test", "guide", draft, onFailed);

describe("fillPostIds", () => {
  test("links to our own posts get the id, the body and the sections alike", async () => {
    const filled = await run(tables, (error) => {
      throw error;
    });
    const ids = (doc: typeof draft.body) =>
      doc.content.flatMap((block) => (block.content ?? []).flatMap((node) => node.marks?.map((mark) => mark.attrs?.postId ?? null) ?? []));
    expect(ids(filled.body)).toEqual([LIVE, null]);
    expect(ids(filled.sections[0]!.body)).toEqual([LIVE, null]);
  });

  test("a failed lookup is reported and changes nothing", async () => {
    const errors: unknown[] = [];
    expect(await run({ ...tables, error: new Error("busy") }, (error) => void errors.push(error))).toBe(draft);
    expect(errors).toHaveLength(1);
  });
});
