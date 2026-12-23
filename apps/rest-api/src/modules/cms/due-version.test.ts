import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { DOC_VERSION } from "@repo/cms";
import { rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { checkRow } from "@repo/cms/publish/check-row";
import { fakeCmsLinks } from "@repo/cms/publish/link-tables.fixture";
import { emptyDoc, FIXTURE_ID, linkDoc, readyRow } from "@repo/cms/publish/post.fixture";
import { blockingProblems } from "@repo/cms/publish/readiness";
import { publishDuePost, type FinishInput } from "@/modules/cms/due-posts";
import { loadDueVersion, rowOfVersion } from "@/modules/cms/due-version";

// A planned update is checked as the version that was stored, whatever the draft says by then.

const REVISION = "22222222-2222-4222-8222-222222222222";
const TAG = "33333333-3333-4333-8333-333333333333";
const post = { content_id: FIXTURE_ID, lock_version: 4, revision_id: REVISION };

/** What cms_content_snapshot stored. */
const version = (overrides: Record<string, unknown> = {}) => ({
  id: FIXTURE_ID,
  type: "guide",
  title: "Set up OBS 32",
  slug: "set-up-obs-32",
  excerpt: "Everything you need to get OBS streaming to Twitch in fifteen minutes.",
  summary: "Install OBS, add a scene, connect Twitch.",
  body: emptyDoc(),
  cover_asset_id: FIXTURE_ID,
  prerequisites: [],
  sections: [
    { id: FIXTURE_ID, title: "Install", anchor: "install", body: emptyDoc(), body_text: "" },
    { id: TAG, title: "Go live", anchor: "go-live", body: linkDoc(), body_text: "" },
  ],
  author_ids: [FIXTURE_ID],
  category_ids: [FIXTURE_ID],
  tag_ids: [TAG],
  related_ids: [TAG],
  ...overrides,
});
/** The draft went on without a title, a cover or an author. */
const draft = readyRow({
  type: "guide",
  status: "published",
  title: "",
  cover_asset_id: null,
  credits: [],
  planned_revision_id: REVISION,
});

let content: Record<string, unknown> | null;
let revision: Record<string, unknown> | null;
let failing: string | null;
const client = {
  from: (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      maybeSingle: async () =>
        failing === table
          ? { data: null, error: new Error(`${table} is down`) }
          : { data: table === "cms_revisions" ? revision : content, error: null },
    };
    return query;
  },
} as unknown as Parameters<typeof loadDueVersion>[0];

beforeEach(() => {
  content = { ...draft };
  revision = { id: REVISION, snapshot: version() };
  failing = null;
});

describe("rowOfVersion", () => {
  it("has the version's text and settings, with the post's own status", () => {
    const row = rowOfVersion(draft, version());
    expect(row).toMatchObject({
      id: FIXTURE_ID,
      status: "published",
      lock_version: 4,
      title: "Set up OBS 32",
      slug: "set-up-obs-32",
    });
    expect(row.sections.map(({ title, position }) => [title, position])).toEqual([
      ["Install", 0],
      ["Go live", 1],
    ]);
    expect(row.credits).toEqual([{ author_id: FIXTURE_ID, position: 0 }]);
    expect(row.tags).toEqual([{ tag_id: TAG }]);
  });

  it("notices a body or a section from a newer editor", () => {
    const newer = { type: "doc", attrs: { v: DOC_VERSION + 1 }, content: [] };
    expect(rowHasFutureBody(rowOfVersion(draft, version()))).toBe(false);
    expect(rowHasFutureBody(rowOfVersion(draft, version({ body: newer })))).toBe(true);
    const sections = [{ id: TAG, title: "One", anchor: "one", body: newer }];
    expect(rowHasFutureBody(rowOfVersion(draft, version({ sections })))).toBe(true);
  });

  it("throws on something that isn't a version", () => {
    expect(() => rowOfVersion(draft, { title: "Half" })).toThrow();
  });
});

describe("loadDueVersion", () => {
  it("reads the draft for a first publish", async () => {
    expect((await loadDueVersion(client, { ...post, revision_id: null }))?.title).toBe("");
  });

  it("reads the stored version for an update", async () => {
    expect((await loadDueVersion(client, post))?.title).toBe("Set up OBS 32");
  });

  it.each([
    ["the post is gone", () => (content = null)],
    ["the update was cancelled", () => (content = { ...draft, planned_revision_id: null })],
    ["another version was planned", () => (content = { ...draft, planned_revision_id: TAG })],
  ])("has nothing to publish when %s", async (_name, change) => {
    change();
    expect(await loadDueVersion(client, post)).toBeNull();
  });

  it.each(["cms_content", "cms_revisions"])("throws when %s can't be read, so it is tried again", async (table) => {
    failing = table;
    await expect(loadDueVersion(client, post)).rejects.toThrow("is down");
  });
});

describe("publishing it", () => {
  const links = fakeCmsLinks(() => ({
    cms_content: [draft as unknown as Record<string, unknown>],
    cms_content_published: [],
    cms_slug_redirects: [],
    cms_assets: [{ id: FIXTURE_ID, alt: "OBS", is_decorative: false }],
  })) as unknown as Parameters<typeof checkRow>[0];
  const publish = async () => {
    spyOn(console, "warn").mockImplementation(() => {});
    const finished: FinishInput[] = [];
    await publishDuePost(
      {
        load: (due) => loadDueVersion(client, due),
        check: (row) => checkRow(links, row, { siteHost: null }),
        finish: async (input) => {
          finished.push(input);
          return null;
        },
      },
      post,
    );
    return finished;
  };

  it("passes, though the draft wouldn't", async () => {
    expect(blockingProblems(await checkRow(links, draft, { siteHost: null }))).not.toEqual([]);
    expect(await publish()).toEqual([
      { contentId: FIXTURE_ID, lockVersion: 4, revisionId: REVISION, outcome: "passed", problems: [] },
    ]);
  });

  it("stops when the version itself doesn't pass", async () => {
    revision = { snapshot: version({ author_ids: [] }) };
    expect(await publish()).toMatchObject([
      { revisionId: REVISION, outcome: "not_ready", problems: ["Add at least one author."] },
    ]);
  });
});
