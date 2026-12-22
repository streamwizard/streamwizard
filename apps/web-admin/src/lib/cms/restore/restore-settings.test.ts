import { describe, expect, it } from "bun:test";
import { restoredSchema, restoreNotes, restoreOptions } from "./restore-settings";

const now = {
  slug: "set-up-obs",
  canonical_url: null,
  noindex: false,
  is_featured: false,
  pinned_rank: null,
  comments_enabled: true,
};

describe("restoreOptions", () => {
  it("lists only the settings that were different", () => {
    expect(restoreOptions(now, now)).toEqual([]);
    expect(restoreOptions({ ...now, slug: "obs-setup", noindex: true }, now)).toEqual([
      { key: "slug", label: "Address (obs-setup)" },
      { key: "noindex", label: "Hide from search engines" },
    ]);
  });

  it("says what the setting goes back to, also when that is off", () => {
    const on = {
      ...now,
      canonical_url: "https://example.com/a",
      noindex: true,
      is_featured: true,
      pinned_rank: 2,
      comments_enabled: false,
    };
    const labels = (then: object, current: object) => restoreOptions(then, current).map((option) => option.label);
    expect(labels(on, now)).toEqual([
      "Canonical URL (https://example.com/a)",
      "Hide from search engines",
      "Featured",
      "Pin position 2",
      "Comments off",
    ]);
    expect(labels(now, on)).toEqual([
      "No canonical URL",
      "Show in search engines",
      "Not featured",
      "Not pinned",
      "Comments on",
    ]);
  });

  it("skips an address from before there was a title, and settings the version doesn't have", () => {
    expect(restoreOptions({ ...now, slug: "untitled-0a1b2c3d" }, now)).toEqual([]);
    expect(restoreOptions({ ...now, slug: null, noindex: null, is_featured: null, comments_enabled: null }, now)).toEqual([]);
  });
});

describe("restoreNotes", () => {
  it("says nothing when everything came back", () => {
    expect(restoreNotes(restoredSchema.parse({ lock_version: 3, left_out: {}, slug_taken_by: null }))).toEqual([]);
  });

  it("names the post that has the address, and counts what was deleted", () => {
    const restored = restoredSchema.parse({
      lock_version: 3,
      slug_taken_by: "OBS basics",
      left_out: { tag_ids: ["a"], image_ids: ["b", "c"] },
    });
    expect(restoreNotes(restored)).toEqual([
      '"OBS basics" has the old address now, so this post keeps its own.',
      "Deleted since that version, so not brought back: 1 tag, 2 images.",
    ]);
  });
});
