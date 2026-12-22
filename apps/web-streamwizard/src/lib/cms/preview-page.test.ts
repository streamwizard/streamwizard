import { describe, expect, it } from "bun:test";
import { leavesPage, previewNotice } from "./preview-page";

const page = new URL("https://streamwizard.org/preview/token#setup");

describe("leavesPage", () => {
  it("keeps jumps within the preview in the preview", () => {
    expect(leavesPage(new URL("#audio", page), page)).toBe(false);
    expect(leavesPage(new URL("#top", page), page)).toBe(false);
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
