import { describe, expect, it } from "bun:test";
import type { Doc } from "@repo/cms";
import { deriveDraft, emptyDraft, type ContentDraft, type DraftSection } from "@/lib/cms/draft";
import type { HeadingState } from "@/lib/cms/editor/heading-anchors";
import { createPageAnchors, keepSectionLinks, withPageLinks } from "./page-links";

const id = (n: number) => `11111111-1111-4111-8111-11111111111${n}`;
const heading = (text: string, anchor?: string) => ({
  type: "heading",
  attrs: { level: 3, ...(anchor ? { anchor } : {}) },
  content: [{ type: "text", text }],
});
const doc = (...content: Doc["content"]): Doc => ({ type: "doc", content });
const section = (n: number, title: string, anchor: string | null = null, body = doc()): DraftSection => ({
  id: id(n),
  title,
  anchor,
  body,
});
const guide = (...sections: DraftSection[]): ContentDraft => ({ ...emptyDraft(), sections });
const links = (draft: ContentDraft) => draft.sections.map(({ anchor }) => anchor);
const saved = (draft: ContentDraft) => deriveDraft("guide", draft).sections?.map(({ anchor }) => anchor);

describe("section links", () => {
  it("keeps the link of a section that is renamed after its first title", () => {
    const named = keepSectionLinks(guide(section(1, "Install OBS")), null);
    const renamed = guide({ ...named.sections[0]!, title: "Install OBS Studio" });
    expect(keepSectionLinks(renamed, null)).toBe(renamed);
    expect(saved(renamed)).toEqual(["install-obs"]);
  });

  it("waits until the title is typed, and for a title at all", () => {
    const draft = guide(section(1, "Inst"), section(2, " "));
    expect(keepSectionLinks(draft, id(1))).toBe(draft);
    expect(links(keepSectionLinks(draft, null))).toEqual(["inst", null]);
  });

  it("gives a new section above one with the same name its own link", () => {
    const draft = guide(section(2, "Install"), section(1, "Install", "install", doc(heading("Windows", "windows"))));
    expect(links(keepSectionLinks(draft, null))).toEqual(["install-2", "install"]);
    // Also when it is saved before the title is finished.
    expect(saved(draft)).toEqual(["install-2", "install"]);
  });

  it("keeps the links when sections with the same headings swap places", () => {
    const opened = withPageLinks(
      guide(section(1, "One", "one", doc(heading("Windows"))), section(2, "Two", "two", doc(heading("Windows", "windows")))),
    );
    const headingLinks = (draft: ContentDraft) =>
      Object.fromEntries(draft.sections.map(({ title, body }) => [title, body.content[0]?.attrs?.anchor]));
    expect(headingLinks(opened)).toEqual({ One: "windows", Two: "windows-2" });
    const swapped = { ...opened, sections: [...opened.sections].reverse() };
    expect(deriveDraft("guide", swapped).toc.map(({ anchor }) => anchor)).toEqual(["two", "windows-2", "one", "windows"]);
  });

  it("opens a section that never had a title without the link made up for it", () => {
    expect(links(withPageLinks(guide(section(1, "", "section"), section(2, "Two", "two"))))).toEqual([null, "two"]);
  });
});

describe("heading links across editors", () => {
  const state = (text: string, anchor: string | null, pos = 0): HeadingState => ({ text, anchor, pos, holdsSelection: false });

  it("lets the original keep its link when a copy lands above it", () => {
    const settle = createPageAnchors();
    const original = { id: "b", headings: [state("Setup", "setup")] };
    expect(settle([{ id: "a", headings: [] }, original], [])).toEqual([[], []]);
    expect(settle([{ id: "a", headings: [state("Setup", "setup")] }, original], [])).toEqual([[{ pos: 0, anchor: "setup-2" }], []]);
  });

  it("lets a heading take its link along to another editor", () => {
    const settle = createPageAnchors();
    settle([{ id: "a", headings: [state("Setup", "setup")] }, { id: "b", headings: [] }], []);
    expect(settle([{ id: "a", headings: [] }, { id: "b", headings: [state("Setup", "setup")] }], [])).toEqual([[], []]);
  });

  it("gives two new headings with the same words in different editors their own", () => {
    const headings = [state("Setup", null)];
    expect(createPageAnchors()([{ id: "a", headings }, { id: "b", headings }], [])).toEqual([
      [{ pos: 0, anchor: "setup" }],
      [{ pos: 0, anchor: "setup-2" }],
    ]);
  });

  it("never takes the link of a section", () => {
    const settle = createPageAnchors();
    expect(settle([{ id: "a", headings: [state("Install", "install")] }], ["install"])).toEqual([[{ pos: 0, anchor: "install-2" }]]);
  });
});
