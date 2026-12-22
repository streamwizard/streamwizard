import { describe, expect, it } from "bun:test";
import { blockingMessage, publicContentUrl, updateNote } from "@/lib/cms/publish/publish";

const warning = { code: "summary_missing", severity: "warning", message: "Add a summary.", place: null } as const;
const error = (message: string) => ({ code: "title_missing", severity: "error", message, place: null }) as const;

describe("blockingMessage", () => {
  it("is null when only warnings are left", () => {
    expect(blockingMessage([warning])).toBeNull();
  });

  it("names the first error and counts the rest", () => {
    expect(
      blockingMessage([warning, error("Pick a cover image."), error("Add at least one author.")]),
    ).toBe("Pick a cover image. Plus 1 more on the Checks tab.");
  });

  it("says which guide section an error is in", () => {
    expect(blockingMessage([{ ...error("Needs a title."), place: { kind: "section", section: 2 } }])).toBe(
      "Section 3: Needs a title.",
    );
  });
});

describe("publicContentUrl", () => {
  it("joins the site URL and the post's path", () => {
    expect(publicContentUrl("https://staging.streamwizard.org", "guide", "set-up-alerts")).toBe(
      "https://staging.streamwizard.org/guides/set-up-alerts",
    );
  });

  it("is null without a site URL", () => {
    expect(publicContentUrl(undefined, "blog", "x")).toBeNull();
  });
});

describe("updateNote", () => {
  it("names the address the page is at now, and where it goes", () => {
    expect(updateNote("/blog/a", "/blog/a")).toBe("The saved draft replaces what's on /blog/a now.");
    expect(updateNote("/blog/b", "/blog/a")).toBe(
      "The saved draft replaces what's on /blog/a now, and the page moves to /blog/b. The old address redirects there.",
    );
  });
});
