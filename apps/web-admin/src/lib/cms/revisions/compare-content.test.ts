import { describe, expect, it } from "bun:test";
import type { Doc } from "@repo/cms";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { readSnapshot } from "@/lib/cms/revisions/snapshot";
import { emptyDraft, type ContentDraft, type DraftSection } from "@/lib/cms/draft";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const doc = (...lines: string[]): Doc => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const section = (n: number, title: string, ...lines: string[]): DraftSection => ({ id: id(n), title, anchor: `s-${n}`, body: doc(...lines) });

/** The row the database copies into a version, every column filled in. */
const COLUMNS = {
  title: "Set up OBS",
  slug: "set-up-obs",
  excerpt: "Short.",
  summary: "Longer.",
  cover_asset_id: id(1),
  body: doc("Intro."),
  seo_title: "OBS setup",
  seo_description: "How to set up OBS.",
  og_asset_id: id(2),
  canonical_url: "https://example.com/obs",
  noindex: true,
  primary_category_id: id(3),
  is_featured: true,
  pinned_rank: 2,
  comments_enabled: false,
  difficulty: "beginner",
  estimated_minutes: 10,
  prerequisites: [{ text: "A PC" }],
};
const SNAPSHOT = {
  ...COLUMNS,
  id: id(9),
  word_count: 1,
  toc: [],
  sections: [{ ...section(4, "First", "One."), body_text: "One." }],
  author_ids: [id(5)],
  category_ids: [id(3)],
  tag_ids: [id(6)],
  related_ids: [id(7)],
};
const ROW = { ...COLUMNS, id: id(9), word_count: 4, toc: [{}], lock_version: 3 };

const full = readSnapshot(SNAPSHOT, ROW, emptyDraft()).draft;
const compare = (before: Partial<ContentDraft>, after: Partial<ContentDraft>) =>
  compareContent({ ...emptyDraft(), ...before }, { ...emptyDraft(), ...after });

describe("every field of a draft", () => {
  const keys = Object.keys(emptyDraft()) as (keyof ContentDraft)[];

  it.each(keys)("reads %s from a version and shows a change to it", (key) => {
    expect(full[key]).not.toEqual(emptyDraft()[key]);
    const diff = compare({}, { [key]: full[key] });
    // Still stored, but reader comments are turned on elsewhere: a difference means nothing.
    expect(diff.changed).toBe(key !== "commentsEnabled");
    if (key === "commentsEnabled") return;
    if (key === "body") expect(diff.body).not.toBeNull();
    else if (key === "sections") expect(diff.sections).toHaveLength(1);
    else expect(diff.fields.map((field) => field.key)).toEqual([key]);
  });

  it("finds nothing between identical versions", () => {
    expect(compareContent(full, structuredClone(full))).toEqual({ fields: [], body: null, sections: [], other: [], changed: false });
  });
});

describe("settings", () => {
  it("shows values the way the editor names them", () => {
    const diff = compare({ difficulty: "beginner", noindex: false }, { difficulty: null, noindex: true });
    expect(diff.fields).toEqual([
      { key: "noindex", label: "Hide from search engines", kind: "value", from: "Off", to: "On" },
      { key: "difficulty", label: "Difficulty", kind: "value", from: "Beginner", to: "" },
    ]);
  });

  it("ignores the order of categories and tags, which has no meaning", () => {
    expect(compare({ tagIds: [id(1), id(2)], categoryIds: [id(3), id(4)] }, { tagIds: [id(2), id(1)], categoryIds: [id(4), id(3)] }).changed).toBe(false);
  });

  it("shows authors that changed places", () => {
    const [field] = compare({ authorIds: [id(1), id(2)] }, { authorIds: [id(2), id(1)] }).fields;
    expect(field).toMatchObject({ kind: "items", of: "author", items: [{ kind: "moved" }] });
  });

  it("marks the words that changed in a title", () => {
    expect(compare({ title: "Set up OBS" }, { title: "Set up OBS fast" }).fields[0]).toMatchObject({
      parts: [
        { kind: "same", text: "Set up OBS" },
        { kind: "added", text: " fast" },
      ],
    });
  });
});

describe("guide sections", () => {
  it("follows a section by its id through a rename and a move", () => {
    const before = [section(1, "One", "a"), section(2, "Two", "b"), section(3, "Three", "c")];
    const after = [{ ...section(3, "Number three", "c") }, before[0]!, before[1]!];
    const { sections } = compare({ sections: before }, { sections: after });
    expect(sections).toMatchObject([{ id: id(3), kind: "changed", moved: -2, title: "Number three", body: { changed: false } }]);
  });

  it("shows the text of a section that came or went", () => {
    const { sections } = compare({ sections: [section(1, "Old", "a")] }, { sections: [section(2, "New", "b")] });
    expect(sections).toMatchObject([
      { kind: "removed", title: "Old", body: { changes: [{ kind: "removed" }] } },
      { kind: "added", title: "New", body: { changes: [{ kind: "added" }] } },
    ]);
  });
});

describe("readSnapshot", () => {
  it("takes what an old version doesn't have from the draft, as restoring does", () => {
    const older: Partial<typeof SNAPSHOT> = { ...SNAPSHOT };
    delete older.comments_enabled;
    expect(readSnapshot(older, ROW, { ...full, commentsEnabled: true }).draft.commentsEnabled).toBe(true);
  });

  it("names a stored column the comparison has no field for", () => {
    const version = readSnapshot({ ...SNAPSHOT, reading_level: 3 }, { ...ROW, reading_level: 4 }, full);
    expect(version.otherColumns).toEqual(["reading_level"]);
    expect(compareContent(version.draft, full, version.otherColumns)).toMatchObject({ changed: true, other: ["reading_level"] });
  });

  it("leaves out columns worked out from the text", () => {
    expect(readSnapshot(SNAPSHOT, ROW, full).otherColumns).toEqual([]);
  });

  it("reads empty text fields, stored as null, as empty", () => {
    expect(readSnapshot({ ...SNAPSHOT, excerpt: null }, ROW, full).draft.excerpt).toBe("");
  });
});
