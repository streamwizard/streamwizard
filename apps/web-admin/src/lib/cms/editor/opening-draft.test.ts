import { afterAll, beforeEach, expect, test } from "bun:test";
import { closeOpeningDraft, forgetOpeningDraft, openingDraftSnapshot } from "@/lib/cms/editor/opening-draft";

const rows = new Map<string, string>();
const KEY = "cms-draft:post-1";

beforeEach(() => {
  rows.clear();
  closeOpeningDraft("post-1");
  (globalThis as { window?: unknown }).window = { localStorage: { getItem: (key: string) => rows.get(key) ?? null } };
});

afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});

test("stays what it was while the editor writes copies of its own", () => {
  rows.set(KEY, "found");
  expect(openingDraftSnapshot("post-1")).toBe("found");
  rows.set(KEY, "typed since");
  expect(openingDraftSnapshot("post-1")).toBe("found");
});

test("text left behind by a blocked save is there on the next visit", () => {
  expect(openingDraftSnapshot("post-1")).toBeNull();
  rows.set(KEY, "never saved");
  closeOpeningDraft("post-1");
  expect(openingDraftSnapshot("post-1")).toBe("never saved");
});

test("is gone once a save landed", () => {
  rows.set(KEY, "found");
  openingDraftSnapshot("post-1");
  forgetOpeningDraft("post-1");
  expect(openingDraftSnapshot("post-1")).toBeNull();
});
