import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { DOC_VERSION } from "@repo/cms";
import { checkRow } from "@repo/cms/publish/check-row";
import { fakeCmsLinks, type CmsLinkTables } from "@repo/cms/publish/link-tables.fixture";
import { linkDoc, readyRow } from "@repo/cms/publish/post.fixture";
import type { ClaimedPost } from "@/modules/cms/due-results";
import type { DuePostDeps, FinishInput } from "@/modules/cms/due-posts";

// The real checks on a stand-in database, where a post moves the way cms_finish_scheduled moves it.

// Same process-wide mock shape as the other rest-api tests.
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
const { publishDuePost } = await import("@/modules/cms/due-posts");

type Row = Record<string, unknown>;
const COVER = "cccccccc-0000-4000-8000-000000000003";
const RETRY = "2026-12-22T09:01:00Z";

let posts: Row[];
let tables: CmsLinkTables;
let finished: FinishInput[];

function scheduled(id: string, overrides: Row = {}): Row {
  return readyRow({ id, slug: id, title: `Post ${id}`, status: "scheduled", cover_asset_id: COVER, ...overrides }) as unknown as Row;
}

function setUp(...rows: Row[]) {
  posts = rows;
  tables = {
    cms_content: posts,
    cms_content_published: [],
    cms_slug_redirects: [],
    cms_assets: [{ id: COVER, alt: "OBS", is_decorative: false }],
  };
}

const client = fakeCmsLinks(() => tables) as unknown as Parameters<typeof checkRow>[0];
const find = (id: string) => posts.find((post) => post.id === id);

const deps: DuePostDeps = {
  load: async ({ content_id }) => (find(content_id) ? readyRow(structuredClone(find(content_id))) : null),
  check: (row) => checkRow(client, row, { siteHost: "site.test" }),
  finish: async (input) => {
    finished.push(input);
    const post = find(input.contentId);
    if (post?.status !== "scheduled" || post.lock_version !== input.lockVersion) return null;
    const row: ClaimedPost = {
      content_id: input.contentId,
      scheduled_by: null,
      ok: input.outcome === "passed",
      result: null,
      error: input.outcome === "passed" ? null : input.outcome,
      detail: null,
      retry_at: input.outcome === "temporary" || input.outcome === "too_new" ? RETRY : null,
    };
    if (row.retry_at) return row;
    post.status = row.ok ? "published" : "draft";
    if (row.ok) tables.cms_content_published.push({ ...post, content_id: post.id });
    return row;
  },
};

const publish = (id: string, overrides: Partial<DuePostDeps> = {}) =>
  publishDuePost({ ...deps, ...overrides }, { content_id: id, lock_version: 4, revision_id: null });

beforeEach(() => {
  finished = [];
  setUp(scheduled("a"));
  spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
});

describe("publishDuePost", () => {
  it("publishes a post that passes, at the version it checked", async () => {
    expect(await publish("a")).toMatchObject({ ok: true, error: null });
    expect(finished).toEqual([{ contentId: "a", lockVersion: 4, revisionId: null, outcome: "passed", problems: [] }]);
  });

  it.each([
    ["the cover is gone", { cover_asset_id: null }, "Pick a cover image."],
    ["the cover isn't in the library any more", { cover_asset_id: "gone" }, "The cover image needs alt text."],
    ["the last author is gone", { credits: [] }, "Add at least one author."],
    ["the excerpt was emptied", { excerpt: "" }, "Write an excerpt: it shows on cards, in search results and in link previews."],
    [
      "a link goes nowhere",
      { body: linkDoc(["alerts", "https://site.test/blog/nothing"]) },
      'The link "alerts" goes to a post that doesn\'t exist: /blog/nothing. Change the link or remove it.',
    ],
    [
      "a guide's section lost its title",
      { type: "guide", sections: [{ id: "s", position: 0, title: "", anchor: null, body: linkDoc() }] },
      "Section 1 needs a title.",
    ],
  ])("stops a post when %s, and says so", async (_name, change, problem) => {
    setUp(scheduled("a", change));
    expect(await publish("a")).toMatchObject({ ok: false, error: `It doesn't pass the checks anymore. ${problem}` });
    expect(finished).toMatchObject([{ outcome: "not_ready", problems: [problem] }]);
    expect(find("a")).toMatchObject({ status: "draft" });
    expect(tables.cms_content_published).toEqual([]);
  });

  it("lets a post through that only has warnings", async () => {
    setUp(scheduled("a", { summary: null, categories: [], body: linkDoc(["b", "/blog/b"]) }), scheduled("b", { status: "draft" }));
    expect(await publish("a")).toMatchObject({ ok: true });
  });

  it("checks what is saved now, not what was due", async () => {
    setUp(scheduled("a", { lock_version: 5, cover_asset_id: null }));
    expect(await publish("a")).toMatchObject({ ok: false });
    expect(finished).toMatchObject([{ lockVersion: 5, outcome: "not_ready" }]);
  });

  it("leaves a post alone that is saved between the check and publishing", async () => {
    const check: DuePostDeps["check"] = async (row) => {
      const items = await deps.check(row);
      Object.assign(find("a")!, { lock_version: 5, cover_asset_id: null });
      return items;
    };
    expect(await publish("a", { check })).toBeNull();
    expect(finished).toMatchObject([{ lockVersion: 4, outcome: "passed" }]);
    expect(find("a")).toMatchObject({ status: "scheduled" });
    // The next tick sees the new version.
    expect(await publish("a")).toMatchObject({ ok: false });
  });

  it("does nothing for a post that is gone", async () => {
    setUp();
    expect(await publish("a")).toBeNull();
    expect(finished).toEqual([]);
  });

  it.each(["cms_assets", "cms_content", "cms_content_published", "cms_slug_redirects"] as const)(
    "tries again when %s can't be read",
    async (broken) => {
      tables.broken = broken;
      expect(await publish("a")).toBeNull();
      expect(finished).toEqual([{ contentId: "a", lockVersion: 4, revisionId: null, outcome: "temporary", problems: [] }]);
      expect(find("a")).toMatchObject({ status: "scheduled" });
    },
  );

  it("tries again when only the links can't be looked up", async () => {
    setUp(scheduled("a", { body: linkDoc(["b", "/blog/b"]) }));
    tables.error = new Error("timeout");
    expect(await publish("a")).toBeNull();
    expect(finished).toMatchObject([{ outcome: "temporary" }]);
  });

  it("tries again when the post can't be read, or the checks never answer", async () => {
    const failing = async () => {
      throw { message: "canceling statement due to statement timeout" };
    };
    await publish("a", { load: failing });
    await publish("a", { check: () => new Promise(() => {}), timeoutMs: 1 });
    expect(finished.map((input) => input.outcome)).toEqual(["temporary", "temporary"]);
  });

  it.each([
    ["a newer document", { body: { type: "doc", attrs: { v: DOC_VERSION + 1 }, content: [] } }],
    [
      "a newer document in a section",
      { type: "guide", sections: [{ id: "s", position: 0, title: "One", body: { type: "doc", attrs: { v: DOC_VERSION + 1 } } }] },
    ],
    ["a kind of post it doesn't know", { type: "podcast" }],
  ])("waits with %s", async (_name, change) => {
    setUp(scheduled("a", change));
    expect(await publish("a")).toBeNull();
    expect(finished).toMatchObject([{ outcome: "too_new", problems: [] }]);
  });
});

describe("several posts due at once", () => {
  const publishAll = async () => {
    const results = [];
    for (const { id } of [...posts]) results.push(await publish(String(id)));
    return results.map((result) => result?.ok);
  };

  it("a link to a post that goes live in the same run holds up neither, in any order", async () => {
    const a = () => scheduled("a", { body: linkDoc(["b", "/blog/b"]) });
    setUp(a(), scheduled("b"));
    expect(await publishAll()).toEqual([true, true]);
    setUp(scheduled("b"), a());
    expect(await publishAll()).toEqual([true, true]);
  });

  it("of two with the same slug one goes live", async () => {
    setUp(scheduled("a", { slug: "same" }), scheduled("b", { slug: "same" }));
    expect(await publishAll()).toEqual([false, true]);
    expect(tables.cms_content_published.map((post) => post.id)).toEqual(["b"]);
  });
});
