import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DOC_VERSION } from "@repo/cms";
import { emptyDraft } from "@/lib/cms/draft";

// What an editor gets back when someone else saved first, and what is stored
// before it goes on with one of the two.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const SAM = "aaaaaaaa-0000-4000-8000-000000000002";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const TAG = "cccccccc-0000-4000-8000-000000000003";
const body = (v = DOC_VERSION) => ({ type: "doc", attrs: { v }, content: [{ type: "paragraph", content: [{ type: "text", text: "Theirs" }] }] });

/** The post as Sam left it. */
const stored = (change = {}) => ({
  id: POST, type: "blog", title: "Theirs", slug: "theirs", excerpt: null, summary: null, cover_asset_id: null, body: body(),
  seo_title: null, seo_description: null, og_asset_id: null, canonical_url: null, noindex: false, primary_category_id: null,
  is_featured: false, pinned_rank: null, comments_enabled: true, difficulty: null, estimated_minutes: null, prerequisites: [],
  sections: [], credits: [], categories: [], tags: [{ tag_id: TAG }], related: [], lock_version: 9, content_version: 4,
  draft_saved_at: "2026-12-22T14:32:00Z", draft_saved_by: SAM, deleted_at: null, ...change,
});

let row: { data: unknown; error: unknown };
let refused: { message: string } | null = null;
let rpcs: [string, Record<string, unknown>][] = [];
let admin = true;

const client = {
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { attrs: { v: DOC_VERSION }, sections: [] }, error: null }) }) }) }),
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcs.push([name, args]);
    return { data: null, error: refused };
  },
};
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!admin) throw new Error("Not signed in");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: client, createAdminClient: () => client }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const contentQueries = await import("@repo/supabase/queries/cms/content");
const taxonomyQueries = await import("@repo/supabase/queries/cms/taxonomy");
const linkQueries = await import("@repo/supabase/queries/cms/links");
const people = await import("@/lib/cms/people");
const { keepBothAction } = await import("./conflict");
const { saveContentDraftAction, saveDraftAction } = await import("./content");

beforeAll(() => {
  spyOn(contentQueries, "getCmsContentForEditor").mockImplementation((async () => row) as never);
  spyOn(taxonomyQueries, "listCmsTags").mockImplementation((async () => ({ data: [{ id: TAG, name: "New tag" }], error: null })) as never);
  spyOn(linkQueries, "listCmsLiveSlugs").mockImplementation((async () => ({ data: [{ content_id: SAM, slug: "news" }], error: null })) as never);
  spyOn(people, "loadCmsPeople").mockImplementation(async () => (id) => (id ? { name: "Sam", avatarUrl: null } : null));
});
afterAll(() => mock.restore());
beforeEach(() => {
  row = { data: stored(), error: null };
  refused = { message: "cms_conflict" };
  rpcs = [];
  admin = true;
});

const mine = { ...emptyDraft(), title: "Mine" };
const save = () =>
  saveDraftAction({ id: POST, type: "blog", draft: mine, kind: "autosave", contentVersion: 3, editorId: TAG, saveNumber: 1 });
const keep = (contentVersion: number | null = 4) => keepBothAction({ id: POST, type: "blog", draft: mine, contentVersion });

describe("a save that came second", () => {
  test("gets what they saved, who it was, and what new tags are called", async () => {
    expect(await save()).toMatchObject({
      conflict: true,
      theirs: {
        draft: { title: "Theirs", tagIds: [TAG] },
        names: { tag: { [TAG]: "New tag" } },
        lockVersion: 9,
        contentVersion: 4,
        savedAt: "2026-12-22T14:32:00Z",
        by: "Sam",
        own: false,
      },
    });
    row = { data: stored({ draft_saved_by: ACTOR }), error: null };
    expect((await save()).theirs).toMatchObject({ own: true, by: null });
  });

  test("is one to try again when their version can't be read right now", async () => {
    row = { data: null, error: new Error("down") };
    expect(await save()).toMatchObject({ conflict: false, final: false, error: "Couldn't save. Your changes are still here, try again?" });
  });

  test("is refused for good when the post is gone, or made by a newer version", async () => {
    row = { data: stored({ deleted_at: "2026-12-22T15:00:00Z" }), error: null };
    expect(await save()).toMatchObject({ conflict: false, final: true, locked: "trash", error: "That post doesn't exist anymore, or it's in the trash." });
    row = { data: stored({ body: body(DOC_VERSION + 1) }), error: null };
    expect(await save()).toMatchObject({ conflict: false, final: true, locked: "newer", error: expect.stringContaining("newer version") });
    row = { data: stored(), error: null };
    expect((await save()).locked).toBeUndefined();
    refused = { message: "cms_not_found" };
    expect(await save()).toMatchObject({ conflict: false, final: true, locked: "trash" });
    refused = { message: "connection lost" };
    expect((await save()).locked).toBeUndefined();
  });

  test("of a tab from before this still gets a plain conflict", async () => {
    row = { data: null, error: new Error("not asked for") };
    const result = await saveContentDraftAction(POST, "blog", 3, mine, "autosave");
    expect(result).toMatchObject({ conflict: true, final: true });
    expect(result.theirs).toBeUndefined();
  });

  test("after a choice keeps nothing more: both sides are stored already", async () => {
    refused = null;
    await saveDraftAction({ id: POST, type: "blog", draft: mine, kind: "resolved", contentVersion: 4, editorId: TAG, saveNumber: 2 });
    expect(rpcs).toMatchObject([["cms_save_draft", { p_revision: "none", p_expected_content_version: 4 }]]);
  });
});

describe("keepBothAction", () => {
  test("stores this draft on the version it was compared with", async () => {
    refused = null;
    expect(await keep()).toEqual({ error: null, theirs: null, final: false });
    expect(rpcs).toMatchObject([
      ["cms_keep_both", { p_content_id: POST, p_actor: ACTOR, p_expected_content_version: 4, p_fields: { title: "Mine" }, p_tag_ids: [] }],
    ]);
    await keep(null);
    expect(rpcs[1]![1].p_expected_content_version).toBeNull();
  });

  test("stores the id of the post in a link to one", async () => {
    refused = null;
    const linking = (attrs: Record<string, unknown>) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text: "News", marks: [{ type: "link", attrs }] }] }],
    });
    await keepBothAction({ id: POST, type: "blog", draft: { ...mine, body: linking({ href: "/blog/news" }) }, contentVersion: 4 });
    expect(rpcs[0]![1].p_fields).toMatchObject({ body: linking({ href: "/blog/news", postId: SAM }) });
  });

  test("gives back what they saved since", async () => {
    expect(await keep()).toMatchObject({ theirs: { draft: { title: "Theirs" }, contentVersion: 4 }, final: true });
  });

  test("says when it failed, and whether trying again can help", async () => {
    refused = { message: "connection lost" };
    expect(await keep()).toEqual({ error: "Couldn't keep your version, so nothing changed. Try again?", theirs: null, final: false });
    refused = { message: "cms_not_found" };
    expect(await keep()).toEqual({ error: "That post doesn't exist anymore, or it's in the trash.", theirs: null, final: true, locked: "trash" });
  });

  test("takes nothing from someone who isn't an admin, or that isn't a draft", async () => {
    admin = false;
    expect((await keep()).error).toBe("Not signed in");
    admin = true;
    expect((await keepBothAction({ id: "x", type: "blog", draft: mine, contentVersion: 1 })).final).toBe(true);
    expect((await keepBothAction({ id: POST, type: "blog", draft: {} as never, contentVersion: 1 })).final).toBe(true);
    expect(rpcs).toEqual([]);
  });
});
