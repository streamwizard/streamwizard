import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  clearLocalDraft,
  isDraftBehind,
  newLocalDraftKey,
  parseLocalDraft,
  readLocalDrafts,
  writeLocalDraft,
  type StoredContentDraft,
} from "@/lib/cms/editor/local-draft";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";

const SAVED = "2026-10-22T09:00:00.123456+00:00";

const makeDraft = (title = "Hello"): ContentDraft => ({ ...emptyDraft(), title, slug: "hello" });

const stored = (overrides: Partial<StoredContentDraft> = {}): StoredContentDraft => ({
  contentId: "post-1",
  version: 1,
  lockVersion: 3,
  baseSavedAt: SAVED,
  savedAt: "2026-10-22T10:00:00.000Z",
  draft: makeDraft(),
  ...overrides,
});

/** Writes a copy the way an editor does, and returns its key. */
function write(contentId: string, title: string, key = newLocalDraftKey(contentId)) {
  writeLocalDraft(key, { contentId, draft: makeDraft(title), lockVersion: 7, baseSavedAt: SAVED });
  return key;
}
const titles = (contentId: string) => readLocalDrafts(contentId).map((copy) => copy.stored.draft.title);

let rows: Map<string, string>;
beforeEach(() => {
  rows = installLocalStorage();
});

afterAll(removeLocalStorage);

test("writes and reads back a draft", () => {
  const key = write("post-1", "Draft title");
  const [read, ...others] = readLocalDrafts("post-1");
  expect(others).toEqual([]);
  expect(read?.key).toBe(key);
  expect(read?.stored).toMatchObject({ contentId: "post-1", lockVersion: 7, baseSavedAt: SAVED });
  expect(read?.stored.draft).toEqual(makeDraft("Draft title"));
});

test("keeps each post's draft apart", () => {
  write("post-1", "One");
  write("post-2", "Two");
  write("post-10", "Ten");
  expect(titles("post-1")).toEqual(["One"]);
  expect(titles("post-2")).toEqual(["Two"]);
});

test("two tabs with the same post each keep their own", () => {
  const first = write("post-1", "First tab");
  write("post-1", "Second tab");
  expect(titles("post-1").sort()).toEqual(["First tab", "Second tab"]);
  clearLocalDraft(first);
  expect(titles("post-1")).toEqual(["Second tab"]);
});

test("the newest copy comes first, and one from before each tab had its own is still found", () => {
  rows.set("cms-draft:post-1:a", JSON.stringify(stored({ savedAt: "2026-10-22T10:00:00.000Z", draft: makeDraft("Older") })));
  const old = stored({ baseSavedAt: undefined, savedAt: "2026-10-22T11:00:00.000Z", draft: makeDraft("Old key") });
  rows.set("cms-draft:post-1", JSON.stringify(old));
  expect(titles("post-1")).toEqual(["Old key", "Older"]);
});

test("clearing removes only that post", () => {
  const key = write("post-1", "One");
  write("post-2", "Two");
  clearLocalDraft(key);
  expect(titles("post-1")).toEqual([]);
  expect(titles("post-2")).toEqual(["Two"]);
});

test("a draft stored under another post is not offered", () => {
  expect(parseLocalDraft(JSON.stringify(stored({ contentId: "other" })), "post-1")).toBeNull();
});

test("rejects an envelope from another version or shape", () => {
  expect(parseLocalDraft(JSON.stringify(stored({ version: 2 as 1 })), "post-1")).toBeNull();
  expect(parseLocalDraft(JSON.stringify({ ...stored(), draft: null }), "post-1")).toBeNull();
  expect(parseLocalDraft(JSON.stringify({ ...stored(), lockVersion: "3" }), "post-1")).toBeNull();
  expect(parseLocalDraft("not json", "post-1")).toBeNull();
  expect(parseLocalDraft(null, "post-1")).toBeNull();
});

test("a copy from before a field existed gets it empty", () => {
  const older = { ...makeDraft("Older"), tagIds: undefined };
  expect(parseLocalDraft(JSON.stringify({ ...stored(), draft: older }), "post-1")?.draft).toEqual(makeDraft("Older"));
});

test("says whether the copy was stored", () => {
  const copy = { contentId: "post-1", draft: makeDraft(), lockVersion: 7, baseSavedAt: SAVED };
  expect(writeLocalDraft("key", copy)).toBe(true);
  expect(writeLocalDraft("key", { ...copy, draft: makeDraft("x".repeat(2_100_000)) })).toBe(false);
  installLocalStorage(() => {
    throw new Error("quota");
  });
  expect(writeLocalDraft("key", copy)).toBe(false);
});

test("a post too big to store leaves nothing behind", () => {
  write("post-1", "x".repeat(2_100_000));
  expect(rows.size).toBe(0);
});

test("a browser that refuses the write leaves nothing behind", () => {
  rows = installLocalStorage(() => {
    throw new Error("quota");
  });
  write("post-1", "One");
  expect(rows.size).toBe(0);
});

test("a copy is behind once the content was saved again, whatever this computer's clock says", () => {
  const server = { savedAt: SAVED, lockVersion: 9 };
  for (const savedAt of ["2020-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z", "whenever"]) {
    // The lock version moved, for a publish or a review, but the content didn't.
    expect(isDraftBehind(stored({ savedAt }), server)).toBe(false);
    expect(isDraftBehind(stored({ savedAt }), { ...server, savedAt: "2026-10-22T09:00:00.123457+00:00" })).toBe(true);
  }
  expect(isDraftBehind(stored({ baseSavedAt: null }), { savedAt: null, lockVersion: 9 })).toBe(false);
  expect(isDraftBehind(stored({ baseSavedAt: null }), server)).toBe(true);
});

test("a copy without a base goes by the lock version", () => {
  const old = stored({ baseSavedAt: undefined });
  expect(isDraftBehind(old, { savedAt: SAVED, lockVersion: 3 })).toBe(false);
  expect(isDraftBehind(old, { savedAt: SAVED, lockVersion: 4 })).toBe(true);
});
