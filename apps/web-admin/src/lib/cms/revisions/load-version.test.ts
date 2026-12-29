import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { loadVersion } from "@/lib/cms/revisions/load-version";
import { LIVE_VERSION, PLANNED_VERSION } from "@/lib/cms/revisions/revision-kinds";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [POST, REVISION, OLD_TAG, NEW_TAG] = [id(1), id(2), id(3), id(4)];

const ROW = {
  id: POST,
  type: "blog",
  title: "Edited",
  slug: "edited",
  body: { type: "doc", content: [] },
  deleted_at: null as string | null,
  prerequisites: [],
  sections: [],
  credits: [],
  categories: [],
  tags: [],
  related: [],
  planned_revision_id: null as string | null,
  published: { snapshot_at: "2026-12-20T10:00:00Z", slug: "live", tag_ids: [NEW_TAG] } as object | null,
};
const VERSION = {
  id: REVISION,
  kind: "publish",
  created_at: "2026-12-20T10:00:00Z",
  created_by: null,
  snapshot: { title: "Live", slug: "live", tag_ids: [OLD_TAG], word_count: 3 },
};

let row: typeof ROW | null = ROW;
let version: typeof VERSION | null = VERSION;
const contentQueries = await import("@repo/supabase/queries/cms/content");
const queries = await import("@repo/supabase/queries/cms/revisions");
const answer = (data: () => unknown) => (async () => ({ data: data(), error: null })) as never;
spyOn(contentQueries, "getCmsContentForEditor").mockImplementation(answer(() => row));
const published = spyOn(queries, "getCmsPublishedRevision").mockImplementation(answer(() => version));
const byId = spyOn(queries, "getCmsRevision").mockImplementation(answer(() => version));

beforeEach(() => {
  row = ROW;
  version = VERSION;
  published.mockClear();
  byId.mockClear();
});
afterAll(() => mock.restore());

test("what is on the site is the version it was published with, with the tags as merged since", async () => {
  const loaded = await loadVersion(POST, LIVE_VERSION);
  expect(loaded).toMatchObject({ live: true, version: { draft: { title: "Live", slug: "live", tagIds: [NEW_TAG] } } });
  expect(loaded!.draft.title).toBe("Edited");
  expect([published.mock.calls.length, byId.mock.calls.length]).toEqual([1, 0]);
});

test("any other version keeps its own tags", async () => {
  expect(await loadVersion(POST, REVISION)).toMatchObject({ live: false, version: { draft: { tagIds: [OLD_TAG] } } });
  expect([published.mock.calls.length, byId.mock.calls.length]).toEqual([0, 1]);
});

test("a post that isn't on the site has no live version, also when it was published before", async () => {
  row = { ...ROW, published: null };
  expect(await loadVersion(POST, LIVE_VERSION)).toBeNull();
  expect(await loadVersion(POST, REVISION)).not.toBeNull();
  // Never published: there is no such version either.
  version = null;
  expect(await loadVersion(POST, LIVE_VERSION)).toBeNull();
});

test("a post in the trash can still be compared with its versions, and has none on the site", async () => {
  row = { ...ROW, published: null, deleted_at: "2026-12-21T10:00:00Z" };
  expect(await loadVersion(POST, LIVE_VERSION)).toBeNull();
  expect(await loadVersion(POST, REVISION)).not.toBeNull();
});

test("a planned update is next to what is on the site, whatever the draft says", async () => {
  row = { ...ROW, planned_revision_id: REVISION };
  byId.mockImplementationOnce(answer(() => ({ ...VERSION, kind: "planned", snapshot: { ...VERSION.snapshot, title: "Planned" } })));
  expect(await loadVersion(POST, PLANNED_VERSION)).toMatchObject({
    live: true,
    planned: { kind: "planned" },
    version: { draft: { title: "Live", tagIds: [NEW_TAG] } },
    draft: { title: "Planned" },
  });
  expect(byId.mock.calls[0]?.slice(1)).toEqual([POST, REVISION]);
});

test("there is no planned update to show once it went live or was cancelled", async () => {
  expect(await loadVersion(POST, PLANNED_VERSION)).toBeNull();
});
