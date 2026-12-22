import { describe, expect, mock, test } from "bun:test";
import { frameAfterSave, linkToSavedDraft, RENEW_PREVIEW_AFTER_MS, UNSAVED_SHARE } from "./preview-link";

const MADE_AT = Date.parse("2026-12-22T10:00:00Z");
const frame = { url: "https://site.example/preview/token", linkId: "1", at: MADE_AT, save: 3 };

describe("frameAfterSave", () => {
  test("loads the same link again while it works", () => {
    expect(frameAfterSave(frame, 4, MADE_AT + 60_000)).toEqual({ ...frame, save: 4 });
  });

  test("never loads a link that is about to run out", () => {
    expect(frameAfterSave(frame, 4, MADE_AT + RENEW_PREVIEW_AFTER_MS)).toBeNull();
    expect(frameAfterSave(frame, 4, MADE_AT + 3 * 60 * 60 * 1000)).toBeNull();
    expect(RENEW_PREVIEW_AFTER_MS).toBeLessThan(60 * 60 * 1000);
  });

  test("has nothing to load before the first link", () => {
    expect(frameAfterSave(null, 0, MADE_AT)).toBeNull();
  });
});

describe("linkToSavedDraft", () => {
  const made = { error: null, url: "https://site.example/preview/token", link: { id: "1" } };

  test("makes the link once everything is saved", async () => {
    expect(await linkToSavedDraft(async () => true, async () => made)).toEqual(made);
  });

  test("makes no link when the last save failed", async () => {
    const makeLink = mock(async () => made);
    const refused = await linkToSavedDraft(async () => false, makeLink);
    expect(refused).toEqual({ error: UNSAVED_SHARE, url: null, link: null });
    expect(makeLink).not.toHaveBeenCalled();
  });
});
