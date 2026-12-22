import { afterAll, beforeEach, expect, test } from "bun:test";
import { emptyDraft } from "@/lib/cms/draft";
import { writeLocalDraft } from "@/lib/cms/editor/local-draft";
import { closeOpeningDraft, forgetOpeningDraft, openingDraftsSnapshot } from "@/lib/cms/editor/opening-draft";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";

const KEY = "cms-draft:post-1:tab-1";
const write = (title: string, key = KEY) =>
  writeLocalDraft(key, { contentId: "post-1", draft: { ...emptyDraft(), title }, lockVersion: 1, baseSavedAt: null });
const offered = () => openingDraftsSnapshot("post-1").map((copy) => copy.stored.draft.title);

beforeEach(() => {
  installLocalStorage();
  closeOpeningDraft("post-1");
});

afterAll(removeLocalStorage);

test("stays what it was while the editor writes copies of its own", () => {
  write("found");
  const first = openingDraftsSnapshot("post-1");
  write("typed since");
  write("another tab", "cms-draft:post-1:tab-2");
  expect(openingDraftsSnapshot("post-1")).toBe(first);
  expect(offered()).toEqual(["found"]);
});

test("text left behind by a blocked save is there on the next visit", () => {
  expect(offered()).toEqual([]);
  write("never saved");
  closeOpeningDraft("post-1");
  expect(offered()).toEqual(["never saved"]);
});

test("is gone once a save landed, and only that one", () => {
  write("found");
  write("another tab", "cms-draft:post-1:tab-2");
  openingDraftsSnapshot("post-1");
  forgetOpeningDraft("post-1", KEY);
  expect(offered()).toEqual(["another tab"]);
});
