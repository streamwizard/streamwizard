import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DOC_VERSION } from "@repo/cms";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";
import { emptyDraft } from "@/lib/cms/draft";
import type { TheirVersion } from "@/types/cms";

// A post stored by a newer deploy holds parts this one can't read. Saving from
// here would drop them, so the action refuses, whatever the editor did.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const POST = "bbbbbbbb-0000-4000-8000-000000000002";

interface Stamp {
  attrs: { v: number } | null;
}

let stored: { data: (Stamp & { sections: Stamp[] }) | null; error: unknown };
let rpcs: string[] = [];
let fields: Record<string, unknown> = {};
let leftOut: unknown;
let revision: unknown;
/** What cms_save_draft raises instead of saving. */
let refused: { message: string } | null = null;
let counted: string[] = [];
let check: Record<string, unknown> = {};
/** All of what cms_save_draft got. */
let sent: Record<string, unknown> = {};
let reported: unknown[] = [];

/** draft_saved_at, readable at the lock version the save left (5). Null: someone moved the post on since. */
let savedAt: { draft_saved_at: string | null } | null = null;

/** Just the calls a save makes: reading the format stamps, cms_save_draft, then when the content changed. */
const fakeClient = {
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => stored,
        eq: (column: string, value: unknown) => ({
          maybeSingle: async () => ({ data: column === "lock_version" && value === 5 ? savedAt : null, error: null }),
        }),
      }),
    }),
  }),
  rpc: async (name: string, args: { p_fields: Record<string, unknown>; p_revision: unknown } & Record<string, unknown>) => {
    rpcs.push(name);
    sent = args;
    fields = args.p_fields;
    revision = args.p_revision;
    check = Object.fromEntries(Object.entries(args).filter(([key]) => /_version$|_editor_id$|_number$/.test(key)));
    if (refused) return { data: null, error: refused };
    const data = { lock_version: 5, content_version: 3, updated_at: "2026-12-22T10:00:00Z", left_out: leftOut };
    return { data, error: null };
  },
};

let admin = (): string => ACTOR;
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => admin() }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeClient,
  createAdminClient: () => fakeClient,
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reported.push(error) }));

const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...realMetrics, trackCmsEvent: (event: string) => void counted.push(event) }));

const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));

const theirVersion = await import("@/lib/cms/their-version");
const contentQueries = await import("@repo/supabase/queries/cms/content");
await keepAdminLog();
const { createContentAction, saveContentDraftAction, saveDraftAction } = await import("./content");
const linkQueries = await import("@repo/supabase/queries/cms/links");

const save = () => saveContentDraftAction(POST, "guide", 4, { ...emptyDraft(), title: "Hi", slug: "hi" }, "autosave");
const EDITOR = "cccccccc-0000-4000-8000-000000000003";
const request = {
  id: POST,
  type: "blog",
  draft: emptyDraft(),
  kind: "autosave",
  contentVersion: 2,
  editorId: EDITOR,
  saveNumber: 7,
} as const;
const stamp = (v: number): Stamp => ({ attrs: { v } });

beforeEach(() => {
  rpcs = [];
  leftOut = undefined;
  refused = null;
  counted = [];
  sent = {};
  reported = [];
  admin = () => ACTOR;
});

describe("saveContentDraftAction", () => {
  test("saves over this version, an older one, and a body from before versions", async () => {
    for (const body of [stamp(DOC_VERSION), stamp(1), { attrs: null }]) {
      rpcs = [];
      stored = { data: { ...body, sections: [stamp(DOC_VERSION)] }, error: null };
      expect(await save()).toMatchObject({ error: null, conflict: false, lockVersion: 5 });
      expect(rpcs).toEqual(["cms_save_draft"]);
    }
  });

  test("a link to a post is stored with the id of that post, and a lookup that fails doesn't stop the save", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    const link = (href: string) => ({
      type: "paragraph",
      content: [{ type: "text", text: "this", marks: [{ type: "link", attrs: { href } }] }],
    });
    const draft = { ...emptyDraft(), body: { type: "doc" as const, content: [link("/blog/news#more"), link("https://twitch.tv/x")] } };
    const attrs = () =>
      (fields.body as typeof draft.body).content.map((block) => block.content[0]!.marks[0]!.attrs);
    let answer: { data: unknown; error: unknown } = { data: [{ content_id: EDITOR, slug: "news" }], error: null };
    const live = spyOn(linkQueries, "listCmsLiveSlugs").mockImplementation((async () => answer) as never);
    try {
      expect(await saveContentDraftAction(POST, "blog", 4, draft, "autosave")).toMatchObject({ error: null, removed: 0 });
      expect(attrs()).toEqual([{ href: "/blog/news#more", postId: EDITOR }, { href: "https://twitch.tv/x" }] as never);
      answer = { data: null, error: new Error("busy") };
      expect(await saveContentDraftAction(POST, "blog", 4, draft, "autosave")).toMatchObject({ error: null });
      expect(attrs()).toEqual([{ href: "/blog/news#more" }, { href: "https://twitch.tv/x" }]);
    } finally {
      live.mockRestore();
    }
  });

  test("returns when the content last changed, not when it was saved", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    savedAt = { draft_saved_at: "2026-12-22T08:00:00Z" };
    expect(await save()).toMatchObject({ error: null, savedAt: "2026-12-22T08:00:00Z" });
    savedAt = null;
    expect(await save()).toMatchObject({ error: null, savedAt: "2026-12-22T10:00:00Z" });
  });

  test("passes on what to do with the version it replaces", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    for (const kind of ["autosave", "manual", "restore"] as const) {
      expect(await saveContentDraftAction(POST, "blog", 4, emptyDraft(), kind)).toMatchObject({ error: null });
      expect(revision).toBe(kind);
    }
  });

  test("refuses when the body or any section was stored by a newer version", async () => {
    for (const row of [
      { ...stamp(DOC_VERSION + 1), sections: [] },
      { ...stamp(DOC_VERSION), sections: [stamp(DOC_VERSION), stamp(DOC_VERSION + 1)] },
    ]) {
      stored = { data: row, error: null };
      expect(await save()).toMatchObject({
        error: "This post was made with a newer version of the editor. Reload the page to edit it.",
        conflict: false,
        lockVersion: null,
      });
    }
    expect(rpcs).toEqual([]);
  });

  test("doesn't save when the version can't be read", async () => {
    stored = { data: null, error: new Error("down") };
    expect(await save()).toMatchObject({ error: "Couldn't save. Your changes are still here, try again?" });
    expect(rpcs).toEqual([]);
  });

  test("counts conflicts and failed saves apart, and an ended session not at all", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    await save();
    expect(counted).toEqual([]);

    refused = { message: "cms_conflict" };
    expect(await save()).toMatchObject({ conflict: true });
    refused = { message: "connection lost" };
    expect(await save()).toMatchObject({ conflict: false, lockVersion: null });
    expect(counted).toEqual(["save_conflict", "save_failed"]);

    admin = () => {
      throw new Error("Not signed in");
    };
    expect(await save()).toMatchObject({ error: "Not signed in" });
    expect(counted).toHaveLength(2);
  });

  test("an unfinished field is stored as typed and doesn't stop the rest", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    const body = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Kept." }] }] };
    for (const unfinished of [{ slug: "hello-" }, { canonicalUrl: "htt" }, { title: "x".repeat(214) }]) {
      const result = await saveContentDraftAction(POST, "blog", 4, { ...emptyDraft(), body, ...unfinished }, "autosave");
      expect(result).toMatchObject({ error: null, lockVersion: 5 });
      expect(fields).toMatchObject({
        body_text: "Kept.",
        slug: unfinished.slug ?? "",
        canonical_url: unfinished.canonicalUrl ?? null,
        title: unfinished.title ?? "",
      });
    }
  });

  test("passes on what was deleted meanwhile, and works with a database that doesn't say", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    expect(await save()).toMatchObject({ error: null, leftOut: null });
    leftOut = { tag_ids: ["t"], merged_tags: [{ from: "old", id: "new", name: "New" }] };
    expect(await save()).toMatchObject({
      error: null,
      leftOut: { tags: ["t"], authors: [], categories: [], related: [], images: [], mergedTags: [{ from: "old", id: "new", name: "New" }] },
    });
  });
});

describe("saveDraftAction", () => {
  test("is checked on the text and the number of the save, and returns both versions", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    expect(await saveDraftAction(request)).toMatchObject({ error: null, lockVersion: 5, contentVersion: 3 });
    expect(check).toEqual({
      p_expected_lock_version: null,
      p_expected_content_version: 2,
      p_editor_id: EDITOR,
      p_save_number: 7,
    });
  });

  test("leaves a tab from before it on the lock version", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    expect(await save()).toMatchObject({ error: null, lockVersion: 5 });
    expect(check).toEqual({ p_expected_lock_version: 4 });
  });

  test("says whether trying again can help", async () => {
    stored = { data: { ...stamp(DOC_VERSION), sections: [] }, error: null };
    refused = { message: "cms_conflict" };
    // What they saved is read for the answer: see conflict.test.ts.
    const read = spyOn(theirVersion, "loadTheirVersion").mockResolvedValue({ lockVersion: 5 } as TheirVersion);
    expect(await saveDraftAction(request)).toMatchObject({ conflict: true, final: true, theirs: { lockVersion: 5 } });
    read.mockRestore();
    refused = { message: "canceling statement due to statement timeout" };
    expect(await saveDraftAction(request)).toMatchObject({ conflict: false, final: false });
    refused = null;
    expect(await saveDraftAction({ ...request, editorId: "me" })).toMatchObject({ conflict: false, final: true });
    stored = { data: { ...stamp(DOC_VERSION + 1), sections: [] }, error: null };
    expect(await saveDraftAction(request)).toMatchObject({ conflict: false, final: true });
  });
});

describe("createContentAction", () => {
  const AUTHOR = "dddddddd-0000-4000-8000-000000000004";
  let author: { data: { id: string } | null; error: unknown };
  const insert = spyOn(contentQueries, "insertCmsContent");
  const lookUp = spyOn(contentQueries, "selectCmsAuthorForUser");
  beforeAll(() => {
    insert.mockImplementation((async () => ({ data: { id: POST }, error: null })) as never);
    lookUp.mockImplementation((async () => author) as never);
  });
  beforeEach(() => {
    insert.mockClear();
    author = { data: { id: AUTHOR }, error: null };
  });
  afterAll(() => {
    insert.mockRestore();
    lookUp.mockRestore();
  });

  test("a template's sections go into the new post, each with its own link, and its writer is the author", async () => {
    expect(await createContentAction("guide", "how-to")).toEqual({ error: null, id: POST, note: null });
    expect(rpcs).toEqual(["cms_save_draft"]);
    expect(sent).toMatchObject({ p_content_id: POST, p_expected_lock_version: 0, p_author_ids: [AUTHOR], p_revision: "none" });
    const sections = sent.p_sections as { title: string; anchor: string }[];
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.every(({ title, anchor }) => title && anchor)).toBe(true);
    expect(new Set(sections.map(({ anchor }) => anchor)).size).toBe(sections.length);
  });

  test("a challenge has its fields from the start, other posts have none", async () => {
    await createContentAction("challenge");
    await createContentAction("blog");
    const challenges = insert.mock.calls.map(([, input]) => input.challenge);
    expect(challenges).toEqual([expect.objectContaining({ commands: [], settings: [] }), null]);
  });

  test("a blank post by someone without an author profile is just the new post", async () => {
    author = { data: null, error: null };
    expect(await createContentAction("blog")).toEqual({ error: null, id: POST, note: null });
    expect(rpcs).toEqual([]);
  });

  test("makes nothing when the author can't be looked up", async () => {
    author = { data: null, error: new Error("down") };
    expect(await createContentAction("blog")).toEqual({ error: "Couldn't create the draft. Try again?", id: null, note: null });
    expect([insert.mock.calls.length, reported]).toEqual([0, [author.error]]);
  });

  test("opens the post and says so when it couldn't be filled in", async () => {
    refused = { message: "canceling statement due to statement timeout" };
    expect(await createContentAction("guide", "how-to")).toEqual({
      error: null,
      id: POST,
      note: "Your draft is here, but the template or your byline may be missing. If so, start a new one.",
    });
    expect(reported).toEqual([refused]);
  });
});
