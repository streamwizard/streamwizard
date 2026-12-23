import { describe, expect, it } from "bun:test";
import { forEditorPane, isFramed, leavesPage, previewNotice } from "./preview-page";

const page = new URL("https://streamwizard.org/preview/token#setup");

describe("leavesPage", () => {
  it("keeps jumps within the preview in the preview", () => {
    expect(leavesPage(new URL("#audio", page), page)).toBe(false);
    expect(leavesPage(new URL("#top", page), page)).toBe(false);
  });

  it("keeps the two pages of a preview in the preview", () => {
    const sharing = new URL("/preview/token/sharing", page);
    expect(leavesPage(sharing, page)).toBe(false);
    expect(leavesPage(new URL("/preview/token", page), sharing)).toBe(false);
    expect(leavesPage(new URL("/preview/another", page), sharing)).toBe(true);
    expect(leavesPage(new URL("https://example.com/preview/token/sharing"), page)).toBe(true);
  });

  it.each(["https://obsproject.com/", "/guides", "/guides/set-up-alerts#audio", "mailto:hi@example.com", ""])(
    "sends %p to a new tab",
    (href) => expect(leavesPage(new URL(href, "https://streamwizard.org/preview/token"), page)).toBe(true),
  );
});

describe("previewNotice", () => {
  it("doesn't call a live post unpublished", () => {
    expect(previewNotice(true)).toContain("This is live already");
    expect(previewNotice(true)).not.toContain("isn't published");
    expect(previewNotice(false)).toContain("This isn't published");
  });

  it("always says who can see it", () => {
    for (const live of [true, false]) expect(previewNotice(live)).toContain("nly people with this link can see it");
  });
});

it("knows the editor's pane from a tab", () => {
  expect(isFramed(new Headers({ "sec-fetch-dest": "iframe" }))).toBe(true);
  expect(isFramed(new Headers({ "sec-fetch-dest": "document" }))).toBe(false);
  expect(isFramed(new Headers())).toBe(false);
});

it("knows a refresh in the editor's pane from a page that is opened by itself", () => {
  const dest = (value: string) => forEditorPane(new Headers({ "sec-fetch-dest": value }));
  expect([dest("iframe"), dest("empty"), dest("document")]).toEqual([true, true, false]);
  expect(forEditorPane(new Headers())).toBe(false);
});
