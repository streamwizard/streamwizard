import { describe, expect, it } from "bun:test";
import { getSchema } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import type { Doc, DocNode } from "@repo/cms";
import { blockText } from "@repo/cms/diff/blocks";
import type { BlockChange } from "@repo/cms/diff/diff-docs";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { deriveDraft, emptyDraft, type ContentDraft, type DraftSection } from "@/lib/cms/draft";
import { nodeAtPath } from "@/lib/cms/editor/check-place";
import { guideOf, id, section } from "@/lib/cms/editor/__fixtures__/guide";
import { compareContent } from "./compare-content";
import { BODY, createLiveComparison, END, type BlockMark, type LiveText } from "./live-marks";

const schema = getSchema(cmsExtensions(""));
const p = (value: string): DocNode => ({ type: "paragraph", ...(value && { content: [{ type: "text", text: value }] }) });
const list = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [p(item)] })),
});
const table = (...rows: string[]): DocNode => ({
  type: "table",
  content: rows.map((row) => ({ type: "tableRow", content: [{ type: "tableCell", content: [p(row)] }] })),
});
const text = (...content: DocNode[]): Doc => ({ type: "doc", content });
const image = (assetId: string, src: string): DocNode => ({ type: "image", attrs: { assetId, alt: "A picture", src } });

/** The draft as the next page load reads it from the database: this is what the history compares. */
function stored(draft: ContentDraft): ContentDraft {
  const { fields, sections } = deriveDraft("guide", draft);
  return { ...draft, body: fields.body as Doc, sections: sections!.map(({ id: own, title, anchor, body }) => ({ id: own, title, anchor, body: body as Doc })) };
}

const marksOf = (live: LiveText, draft: LiveText) => createLiveComparison(live).all(draft);
const bodyMarks = (before: Doc, after: Doc) =>
  marksOf({ body: before, sections: [] }, { body: after, sections: [] }).texts.get(BODY)!;
const said = (marks: BlockMark[]) => marks.map(({ words, edge, path }) => `${words}${edge ? ` (${edge})` : ""} @${path.join(".")}`);

describe("the marks next to blocks", () => {
  it("say what is new, changed and removed, next to the block it is about", () => {
    const before = text(p("The first one."), p("Goes away."), list("Camera", "Microphone"), p("Stays the same."), p("The last one."));
    const after = text(p("The first new one."), list("Camera", "Lights and more", "Microphone"), p("Stays the same."));
    expect(said(bodyMarks(before, after))).toEqual([
      "Changed paragraph @0",
      "Removed here: paragraph (above) @1.0.0",
      "New list item @1.1.0",
      "Removed here: paragraph (below) @2",
    ]);
  });

  it("name what isn't in the words themselves", () => {
    const heading = (level: number): DocNode => ({ type: "heading", attrs: { level, anchor: "a" }, content: [{ type: "text", text: "Setup" }] });
    expect(said(bodyMarks(text(heading(2)), text(heading(3))))).toEqual(["Changed heading 3: Heading 2 is now heading 3 @0"]);
  });

  it("have a place when nothing is left", () => {
    expect(said(bodyMarks(text(p("One."), p("Two.")), text()))).toEqual(["Removed here: 2 blocks (below) @0"]);
    expect(said(bodyMarks(text(), text(p("New."))))).toEqual(["New paragraph @0"]);
  });

  it("aren't there for a link that only got the id of its post, but are for one that goes to another", () => {
    const link = (postId?: string) =>
      text({ type: "paragraph", content: [{ type: "text", text: "this", marks: [{ type: "link", attrs: { href: "/blog/a", postId: postId ?? null } }] }] });
    expect(bodyMarks(link(), link(id(1)))).toEqual([]);
    expect(bodyMarks(link(id(1)), link())).toEqual([]);
    expect(said(bodyMarks(link(id(1)), link(id(2))))).toEqual([
      "Changed paragraph: Link goes to another post now, at the same address: /blog/a @0",
    ]);
  });

  it("aren't there for the same text, or for another file of the same image", () => {
    const asset = id(9);
    expect(bodyMarks(text(p("Same."), image(asset, "https://a.example/1.png")), text(p("Same."), image(asset, "https://a.example/2.png")))).toEqual([]);
  });
});

describe("the marks of sections", () => {
  const live = guideOf();
  const words = (draft: Partial<ContentDraft>) =>
    [...marksOf(live, guideOf(draft)).sections].map(([at, { words: own, removed }]) => [at, own, removed.map((one) => one.title)]);

  it("say new, moved, another title and another link", () => {
    expect(words({ sections: [section(3), section(1), { ...section(2), title: "Renamed" }, section(4)] })).toEqual([
      [id(3), ["Moved up 2 places"], []],
      [id(2), ["Other title"], []],
      [id(4), ["New section"], []],
    ]);
    expect(words({ sections: [{ ...section(1), anchor: "other" }, section(2), section(3)] })).toEqual([[id(1), ["Other link to this section"], []]]);
  });

  it("keep the place of one that was removed", () => {
    expect(words({ sections: [section(1), section(3)] })).toEqual([[id(3), [], ["Section 2"]]]);
    expect(words({ sections: [section(1)] })).toEqual([[END, [], ["Section 2", "Section 3"]]]);
    expect(words({ sections: [] })).toEqual([[END, [], ["Section 1", "Section 2", "Section 3"]]]);
  });

  it("leave a title alone that a save would store the same", () => {
    expect(words({ sections: [{ ...section(1), title: "Section 1 " }, { ...section(2), anchor: null }, section(3)] })).toEqual([]);
  });
});

it("compares a text again only when it changed", () => {
  const live = guideOf();
  const comparison = createLiveComparison(live);
  const draft = guideOf({ sections: [section(1, "Other text"), section(2), section(3)] });
  const first = comparison.all(draft);
  const next = comparison.all({ ...draft, sections: [draft.sections[0]!, section(2, "Typed"), draft.sections[2]!] });
  expect(next.texts.get(id(1))).toBe(first.texts.get(id(1)));
  expect(next.texts.get(BODY)).toBe(first.texts.get(BODY));
  expect(next.texts.get(id(2))).toHaveLength(1);
});

// Random edits to a guide: whatever they are, the marks are the history's list
// for the stored draft, and each one is next to the block the history names.
describe("the same as the history", () => {
  let state = 722;
  const below = (max: number) => (state = (state * 16_807) % 2_147_483_647) % max;
  const WORDS = "alerts scene bitrate camera stream overlay the a of settings".split(" ");
  const sentence = () => Array.from({ length: 1 + below(6) }, () => WORDS[below(WORDS.length)]).join(" ");
  // The editor gives a heading its link as soon as the cursor leaves it.
  let headings = 0;
  const MAKE = [
    () => p(sentence()),
    () => p(""),
    () => list(sentence(), sentence()),
    () => table(sentence(), sentence()),
    () => ({ type: "callout", attrs: { variant: "tip" }, content: [p(sentence()), list(sentence())] }),
    () => ({ type: "blockquote", content: [p(sentence())] }),
    () => ({ type: "horizontalRule" }),
    () => ({ type: "heading", attrs: { level: 2 + below(3), anchor: `heading-${headings++}` }, content: [{ type: "text", text: sentence() }] }),
    () => image(id(below(5)), "https://a.example/x.png"),
  ] satisfies (() => DocNode)[];
  const block = (): DocNode => MAKE[below(MAKE.length)]!();
  const body = () => text(...Array.from({ length: below(7) }, block));

  const editBlocks = (nodes: DocNode[]): DocNode[] => {
    const next = structuredClone(nodes);
    for (let times = below(4); times > 0; times--) {
      const at = below(next.length + 1);
      if (below(3) === 0) next.splice(at, 0, block());
      else if (below(2) === 0) next.splice(at, 1);
      else if (next.length > 0) next.splice(below(next.length), 0, ...next.splice(at, 1));
    }
    return next;
  };
  const editSections = (sections: DraftSection[]) => {
    const next = sections.map((one) => ({
      ...one,
      title: below(5) === 0 ? sentence() : one.title,
      body: text(...editBlocks(one.body.content)),
    }));
    if (below(3) === 0) next.splice(below(next.length + 1), 0, { ...section(10 + below(1000)), body: body() });
    if (below(3) === 0) next.splice(below(next.length + 1), 1);
    if (below(3) === 0) next.push(...next.splice(below(next.length + 1), 1));
    return next;
  };
  const kinds = (changes: BlockChange[]) => changes.flatMap(({ kind }) => (kind === "same" ? [] : [kind]));
  const markKinds = (marks: BlockMark[] = []) => marks.flatMap(({ changes }) => kinds(changes));

  it("in 400 random drafts", () => {
    for (let round = 0; round < 400; round++) {
      const live = stored({ ...emptyDraft(), body: body(), sections: [1, 2, 3, 4].map((n) => ({ ...section(n), body: body() })) });
      const draft = { ...live, body: text(...editBlocks(live.body.content)), sections: editSections(live.sections) };
      const history = compareContent(live, stored(draft));
      const marks = marksOf(live, draft);

      expect(markKinds(marks.texts.get(BODY))).toEqual(kinds(history.body?.changes ?? []));
      const shown = [...marks.sections.values()].flatMap(({ change, removed }) => [...removed, ...(change ? [change] : [])]);
      expect(shown.map(({ id: at, kind, moved }) => [at, kind, moved])).toEqual(history.sections.map(({ id: at, kind, moved }) => [at, kind, moved]));
      for (const { id: at, kind, body: diff } of history.sections)
        if (kind !== "removed") expect(markKinds(marks.texts.get(at))).toEqual(kinds(diff.changes));

      const texts = new Map([[BODY, draft.body], ...draft.sections.map((one) => [one.id, one.body] as const)]);
      for (const [at, found] of marks.texts) {
        if (texts.get(at)!.content.length === 0) continue;
        const open = PMNode.fromJSON(schema, texts.get(at));
        for (const { path, changes, edge } of found) {
          const next = nodeAtPath(open, path);
          expect(next).not.toBeNull();
          const [change] = changes;
          if (edge || !change || change.kind === "removed" || change.kind === "same") continue;
          expect(next!.node.type.name).toBe(change.after.type);
          expect(next!.node.textContent).toBe(blockText(change.after));
        }
      }
    }
  });
});
