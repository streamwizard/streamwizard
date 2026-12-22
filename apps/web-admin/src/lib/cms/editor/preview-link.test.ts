import { describe, expect, mock, test } from "bun:test";
import { linkToSavedDraft, linkWorks, RENEW_PREVIEW_AFTER_MS, UNSAVED_SHARE } from "./preview-link";

const MADE_AT = Date.parse("2026-12-22T10:00:00Z");
const frame = { url: "https://site.example/preview/token", linkId: "1", at: MADE_AT, renewal: 0 };

describe("linkWorks", () => {
  test("keeps a link while it works", () => {
    expect(linkWorks(frame, MADE_AT + 60_000)).toBe(true);
  });

  test("never counts on a link that is about to run out", () => {
    expect(linkWorks(frame, MADE_AT + RENEW_PREVIEW_AFTER_MS)).toBe(false);
    expect(linkWorks(frame, MADE_AT + 3 * 60 * 60 * 1000)).toBe(false);
    expect(RENEW_PREVIEW_AFTER_MS).toBeLessThan(60 * 60 * 1000);
  });
});

describe("linkToSavedDraft", () => {
  const made = { error: null, url: "https://site.example/preview/token", link: { id: "1" } };

  test("makes the link once everything is saved", async () => {
    expect(
      await linkToSavedDraft(
        async () => true,
        async () => made,
      ),
    ).toEqual(made);
  });

  test("makes no link when the last save failed", async () => {
    const makeLink = mock(async () => made);
    const refused = await linkToSavedDraft(async () => false, makeLink);
    expect(refused).toEqual({ error: UNSAVED_SHARE, url: null, link: null });
    expect(makeLink).not.toHaveBeenCalled();
  });
});
