import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { closeOpeningDraft, openingDraftsSnapshot } from "@/lib/cms/editor/opening-draft";
import { installLocalStorage, removeLocalStorage } from "./__fixtures__/local-storage";

const OPENED = "2026-12-22T10:00:00+00:00";
const LATER = "2026-12-22T11:00:00+00:00";
const text = (title: string): ContentDraft => ({ ...emptyDraft(), title });
const kept = () => readLocalDrafts("post-1").map(({ stored }) => [stored.draft.title, stored.baseSavedAt]);

beforeEach(() => {
  installLocalStorage();
  closeOpeningDraft("post-1");
});
afterAll(removeLocalStorage);

test("a copy says which version it builds on, and goes once its text is saved", () => {
  const copy = createLocalCopy("post-1", OPENED);
  copy.keep(text("One"), 1);
  expect(kept()).toEqual([["One", OPENED]]);
  copy.landed(LATER);
  expect(kept()).toEqual([]);
  copy.keep(text("Two"), 2);
  expect(kept()).toEqual([["Two", LATER]]);
});

test("a copy with someone else's save in it builds on that one, and still isn't saved", () => {
  const copy = createLocalCopy("post-1", OPENED);
  copy.keep(text("Mine"), 1);
  copy.rebase(LATER);
  copy.keep(text("Mine and theirs"), 2);
  expect(kept()).toEqual([["Mine and theirs", LATER]]);
});

describe("leaving the page", () => {
  test("keeps text the server doesn't have", () => {
    createLocalCopy("post-1", OPENED).leave(text("Unsaved"), 1, true);
    expect(kept()).toEqual([["Unsaved", OPENED]]);
  });

  test("keeps nothing of an unchanged post", () => {
    createLocalCopy("post-1", OPENED).leave(text("Same"), 1, false);
    expect(kept()).toEqual([]);
  });

  test("drops the copy of something that was typed and taken back", () => {
    const copy = createLocalCopy("post-1", OPENED);
    copy.keep(text("Typo"), 1); // the save failed
    copy.leave(text("Same"), 1, false);
    expect(kept()).toEqual([]);
  });

  test("while the restore question is open keeps the copy it offers", () => {
    createLocalCopy("post-1", OPENED).keep(text("Offered"), 1);
    createLocalCopy("post-1", LATER).leave(text("The server's"), 2, false);
    expect(kept()).toEqual([["Offered", OPENED]]);
  });
});

test("a save in one tab leaves the copy of another tab alone", () => {
  const first = createLocalCopy("post-1", OPENED);
  const second = createLocalCopy("post-1", OPENED);
  first.keep(text("First tab"), 1);
  second.keep(text("Second tab"), 1);
  second.landed(LATER);
  expect(kept()).toEqual([["First tab", OPENED]]);
});

test("a restored copy stays until its text is saved, still based on what it was based on", () => {
  createLocalCopy("post-1", OPENED).keep(text("Mine"), 1);
  const copy = createLocalCopy("post-1", LATER);
  const [offered] = openingDraftsSnapshot("post-1");
  copy.restore(offered!);
  expect(kept()).toEqual([["Mine", OPENED]]);
  expect(copy.isRestored()).toBe(true);
  copy.leave(text("Mine and more"), 5, true);
  expect(kept()).toEqual([["Mine and more", OPENED]]);
  copy.landed(LATER);
  expect(kept()).toEqual([]);
  expect(openingDraftsSnapshot("post-1")).toEqual([]);
  expect(copy.isRestored()).toBe(false);
});
