import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

// Taking over or dismissing a change an AI agent proposed. What goes into the
// draft is worked out here; the save itself is in cms_proposals.test.sql.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000001";
const PROPOSAL = "cccccccc-0000-4000-8000-000000000001";
const DECIDED = "Someone already decided on this change, or the post is in the trash.";

let signedIn = true;
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!signedIn) throw new Error("Not authorized");
    return ACTOR;
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, supabaseAdmin: {}, createAdminClient: () => ({}) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const body = (text: string, attrs?: object) => ({
  type: "doc",
  ...(attrs && { attrs }),
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const text = {
  title: "Title", excerpt: "", summary: "Short", seoTitle: "", seoDescription: "", prerequisites: [], sections: [],
  body: body("Old"),
};
const stored = { base_version: 4, base: text, proposed: { ...text, title: "Agent's title", body: body("Agent's") } };
const row = {
  id: POST, type: "blog", status: "published", deleted_at: null as string | null, lock_version: 9, content_version: 4,
  title: "Title", slug: "title", excerpt: null, summary: "Short", seo_title: null, seo_description: null,
  cover_asset_id: null, og_asset_id: null, canonical_url: null, noindex: true, primary_category_id: null,
  is_featured: false, pinned_rank: null, comments_enabled: false, difficulty: null, estimated_minutes: null,
  prerequisites: [], body: body("Old"), sections: [], credits: [], categories: [], tags: [], related: [],
};
let post: Partial<typeof row>;
let proposal: Partial<typeof stored> | null;
let answer: { data: unknown; error: unknown };

const queries = await import("@repo/supabase/queries/cms/proposals");
const content = await import("@repo/supabase/queries/cms/content");
const spies = [
  spyOn(queries, "getOpenCmsProposal").mockImplementation((async () => ({
    data: proposal && { id: PROPOSAL, content_id: POST, ...stored, ...proposal },
    error: null,
  })) as never),
  spyOn(content, "getCmsContentForEditor").mockImplementation((async () => ({ data: { ...row, ...post }, error: null })) as never),
];
const live = spyOn(await import("@repo/supabase/queries/cms/links"), "listCmsLiveSlugs").mockImplementation((async () => ({
  data: [{ content_id: ACTOR, slug: "news" }],
  error: null,
})) as never);
const take = spyOn(queries, "takeCmsProposal").mockImplementation((async () => answer) as never);
const dismiss = spyOn(queries, "dismissCmsProposal").mockImplementation((async () => answer) as never);
const logged = spyOn(console, "error").mockImplementation(() => {});
const { dismissProposalAction, showProposalAction, takeProposalAction } = await import("./proposals");

const takeOver = (change: object = {}) =>
  takeProposalAction({ id: PROPOSAL, lockVersion: 9, contentVersion: 4, replaceNewer: false, ...change });

beforeEach(() => {
  signedIn = true;
  post = {};
  proposal = {};
  answer = { data: { lock_version: 10, left_out: {} }, error: null };
  for (const spy of [take, dismiss]) spy.mockClear();
});
afterAll(() => {
  for (const spy of [...spies, live, take, dismiss, logged]) spy.mockRestore();
  mock.restore();
});

test("shows what a change would do to the text as it is now", async () => {
  const { proposal: shown, error } = await showProposalAction(PROPOSAL);
  expect(error).toBeNull();
  expect(shown).toMatchObject({ contentVersion: 4, guide: false, older: false, clashes: [], canKeep: true });
  expect(shown!.diff.fields.map((field) => field.key)).toEqual(["title"]);
  expect(shown!.diff.body?.changed).toBe(true);
});

test("takes a change over at the version the admin holds, settings untouched", async () => {
  expect(await takeOver()).toEqual({ error: null, lockVersion: 10, notes: [] });
  const [, input] = take.mock.calls[0]!;
  expect(input).toMatchObject({ id: PROPOSAL, actorId: ACTOR, lockVersion: 9, sections: null });
  expect(input.fields).toMatchObject({
    title: "Agent's title", body_text: "Agent's", summary: "Short", slug: "title", noindex: true, comments_enabled: false,
  });
});

test("stores the id of the post in a link the change adds", async () => {
  const linking = (attrs: object) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "News", marks: [{ type: "link", attrs }] }] }],
  });
  proposal = { proposed: { ...text, body: linking({ href: "/blog/news" }) as never } };
  expect((await takeOver()).error).toBeNull();
  expect(take.mock.calls[0]![1].fields).toMatchObject({ body: linking({ href: "/blog/news", postId: ACTOR }) });
});

test("says when a change was made on an older text, and leaves newer text alone unless told otherwise", async () => {
  post = { content_version: 5, title: "Newer title" };
  const { proposal: shown } = await showProposalAction(PROPOSAL);
  expect(shown).toMatchObject({ contentVersion: 5, older: true, clashes: ["Title"], canKeep: true });
  await takeOver({ contentVersion: 5 });
  expect(take.mock.calls[0]![1].fields).toMatchObject({ title: "Newer title", body_text: "Agent's" });
  await takeOver({ contentVersion: 5, replaceNewer: true });
  expect(take.mock.calls[1]![1].fields).toMatchObject({ title: "Agent's title", body_text: "Agent's" });

  post = { ...post, body: body("Newer") };
  expect((await showProposalAction(PROPOSAL)).proposal).toMatchObject({ clashes: ["Title", "Body"], canKeep: false });
});

test("doesn't take over next to text the admin hasn't seen", async () => {
  post = { content_version: 5 };
  expect(await takeOver()).toEqual({
    error: "The text changed while this was open. Look at the change again.", lockVersion: null, notes: [],
  });
  post = { lock_version: 10 };
  expect((await takeOver()).error).toBe("The post changed since you opened it. Reload and try again.");
  expect(take).not.toHaveBeenCalled();
  post = {};
  answer = { data: null, error: { code: "P0001", message: "cms_conflict" } };
  expect((await takeOver()).error).toBe("The post changed since you opened it. Reload and try again.");
});

test("only once, and not for a post in the trash", async () => {
  proposal = null;
  expect((await showProposalAction(PROPOSAL)).error).toBe(DECIDED);
  expect((await takeOver()).error).toBe(DECIDED);
  proposal = {};
  post = { deleted_at: "2026-12-22T10:00:00Z" };
  expect((await takeOver()).error).toBe(DECIDED);
  expect(take).not.toHaveBeenCalled();
  answer = { data: null, error: null };
  expect((await dismissProposalAction(PROPOSAL)).error).toBe(DECIDED);
});

test("a change in a newer format waits for a newer editor", async () => {
  proposal = { proposed: { ...stored.proposed, body: body("x", { v: 999 }) } as never };
  expect((await showProposalAction(PROPOSAL)).error).toContain("newer version of the editor");
  expect((await takeOver()).error).toContain("newer version of the editor");
  expect(take).not.toHaveBeenCalled();
});

test("dismissing says who did, and changes no post", async () => {
  answer = { data: { content_id: POST }, error: null };
  expect(await dismissProposalAction(PROPOSAL)).toEqual({ error: null });
  expect(dismiss.mock.calls[0]!.slice(1)).toEqual([PROPOSAL, ACTOR]);
  expect(take).not.toHaveBeenCalled();
});

test("is for admins, with proper ids", async () => {
  for (const id of ["1", null]) expect((await dismissProposalAction(id as never)).error).toBe(DECIDED);
  signedIn = false;
  for (const result of [await showProposalAction(PROPOSAL), await takeOver(), await dismissProposalAction(PROPOSAL)])
    expect(result.error).toBeTruthy();
  expect(take).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
});
