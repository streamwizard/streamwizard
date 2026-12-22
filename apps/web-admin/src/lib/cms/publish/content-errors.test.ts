import { describe, expect, it } from "bun:test";
import { classifyContentError, describeScheduleError } from "@/lib/cms/publish/content-errors";

describe("classifyContentError", () => {
  it("reads the database functions' prefixes", () => {
    expect(classifyContentError({ message: "cms_conflict" })).toEqual({ kind: "conflict" });
    expect(classifyContentError({ message: "cms_not_found" })).toEqual({ kind: "not_found" });
    expect(classifyContentError({ message: "cms_invalid: at least one author is required" })).toEqual({
      kind: "message",
      message: "Add at least one author.",
    });
    expect(classifyContentError({ message: "cms_invalid: something new" })).toEqual({
      kind: "message",
      message: "Can't do that: something new.",
    });
  });

  it("explains slug clashes and bad slugs", () => {
    expect(
      classifyContentError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "cms_content_published_slug_key"',
      }),
    ).toMatchObject({
      kind: "message",
    });
    expect(
      classifyContentError({ message: "cms_invalid: the slug needs lowercase letters, numbers and single dashes" }),
    ).toEqual({
      kind: "message",
      message: "Slugs use lowercase letters, numbers and single dashes, like set-up-obs.",
    });
    expect(classifyContentError({ message: 'cms_invalid: the slug is already used by "The "best" clips"' })).toEqual({
      kind: "message",
      message: 'Already used by "The "best" clips". You can keep writing, but pick another slug before you publish.',
    });
  });

  it("explains the other publish rules", () => {
    expect(classifyContentError({ message: "cms_invalid: the canonical URL has to start with https://" })).toEqual({
      kind: "message",
      message: "The canonical URL has to start with https://.",
    });
    expect(classifyContentError({ message: "cms_invalid: the title is too long (214 of 200 characters)" })).toEqual({
      kind: "message",
      message: "Can't do that: the title is too long (214 of 200 characters).",
    });
  });

  it("leaves everything else unknown", () => {
    expect(classifyContentError(new Error("socket hang up"))).toEqual({ kind: "unknown" });
    expect(classifyContentError(null)).toEqual({ kind: "unknown" });
  });
});

describe("describeScheduleError", () => {
  it("turns the stored database reason into the editor's wording", () => {
    expect(describeScheduleError("cms_invalid: at least one author is required")).toBe("Add at least one author.");
    expect(describeScheduleError("something unexpected")).toBe("something unexpected");
  });
});
