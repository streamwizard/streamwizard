import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import type { Doc, DocNode } from "@repo/cms";
import { placesIn } from "@repo/cms/publish/post-place";
import { publishReadiness, type CheckCode } from "@repo/cms/publish/readiness";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { emptyDraft } from "@/lib/cms/draft";
import { nodeAtPlace, placeOfSelection, selectionAtPlace, type BlockPlace } from "./check-place";

const schema = getSchema(cmsExtensions(""));
const text = (value: string, href?: string): DocNode => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
const paragraph = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const list = (...items: DocNode[][]): DocNode => ({
  type: "bulletList",
  content: items.map((content) => ({ type: "listItem", content })),
});
const cell = (...content: DocNode[]): DocNode => ({ type: "tableCell", content });
const table = (...cells: DocNode[]): DocNode => ({ type: "table", content: [{ type: "tableRow", content: cells }] });
const image: DocNode = { type: "image", attrs: { assetId: "a", src: "https://cdn.test/a.png", alt: "" } };

const open = (...content: DocNode[]) => schema.nodeFromJSON({ type: "doc", content });
/** What the checks of a post with this text say about it. */
const placeOf = (doc: PMNode, code: CheckCode): BlockPlace => {
  const items = publishReadiness("blog", { ...emptyDraft(), body: doc.toJSON() as Doc });
  const place = items.find((item) => item.code === code)?.place;
  if (place?.kind !== "block") throw new Error(`no place in the text for ${code}`);
  return place;
};
/** The text before and after the cursor in its block, or the block that is selected. */
const cursor = (doc: PMNode, code: CheckCode, place = placeOf(doc, code)) => {
  const selection = selectionAtPlace(doc, code, place);
  if (!selection) return null;
  if (selection instanceof NodeSelection) return selection.node.type.name;
  const { parent, parentOffset } = selection.$from;
  return `${parent.textBetween(0, parentOffset, "", "_")}|${parent.textBetween(parentOffset, parent.content.size, "", "_")}`;
};

describe("the cursor for a check", () => {
  test("goes in a link in a list in a list", () => {
    const deep = list([paragraph(text("One"))], [paragraph(text("Two")), list([paragraph(text("See ")), paragraph(text("or "), text("this", "/blog/a"))])]);
    expect(cursor(open(paragraph(text("Hi")), deep), "link_text_vague")).toBe("or t|his");
  });

  test("goes in a cell of a table, and in the first one for the table itself", () => {
    const doc = open(paragraph(text("Hi")), table(cell(paragraph(text("A"))), cell(paragraph(text("B")), paragraph(text("x "), text("here", "/blog/a")))));
    expect(cursor(doc, "link_text_vague")).toBe("x h|ere");
    expect(cursor(doc, "table_without_header")).toBe("|A");
  });

  test("selects an image", () => {
    expect(cursor(open(paragraph(text("Hi")), image), "image_missing_alt")).toBe("image");
  });

  test("goes in an empty heading", () => {
    const doc = open(paragraph(text("Hi")), { type: "heading", attrs: { level: 2 } }, paragraph(text("More")));
    expect(selectionAtPlace(doc, "heading_empty", placeOf(doc, "heading_empty"))?.$from.parent.type.name).toBe("heading");
  });

  test("goes right before the words the tone checks are about, after a line break too", () => {
    const doc = open(list([paragraph(text("Fine."), { type: "hardBreak" }, text("One "), text("two", "/blog/a"), text(" — three"))]));
    expect(cursor(doc, "tone_em_dash")).toBe("Fine._One two |— three");
  });
});

describe("a place that is no longer there", () => {
  const place = (path: number[], node: string): BlockPlace => ({ kind: "block", path, node });

  test("is not found when the text got shorter", () => {
    const doc = open(list([paragraph(text("One"))]));
    for (const path of [[1], [0, 4], [0, 0, 0, 0, 0], [0, 0, 0, 7]]) expect(nodeAtPlace(doc, place(path, "text"))).toBeNull();
  });

  test("is not found when something else is there now", () => {
    const doc = open(paragraph(text("One")), table(cell(paragraph(text("A")))));
    expect(nodeAtPlace(doc, place([0], "table"))).toBeNull();
    expect(selectionAtPlace(doc, "image_missing_alt", place([1], "image"))).toBeNull();
    expect(nodeAtPlace(doc, place([1], "table"))?.pos).toBe(5);
  });

  test("has the cursor at the start when only the words changed", () => {
    expect(cursor(open(paragraph(text("One"))), "tone_em_dash", place([0], "paragraph"))).toBe("|One");
  });
});

test("the place of the cursor is the block it was put in, for every kind of block", () => {
  const heading: DocNode = { type: "heading", attrs: { level: 2 }, content: [text("Set up")] };
  const deep = list([paragraph(text("One"))], [paragraph(text("Two")), list([paragraph(text("Three"))])]);
  const embed: DocNode = { type: "embed", attrs: { provider: "youtube", id: "abc" } };
  const doc = open(heading, deep, table(cell(paragraph(text("A"))), cell(paragraph(text("B")))), image, { type: "horizontalRule" }, embed, paragraph());
  const places = placesIn(doc.toJSON() as Doc, 1);
  expect(places).toHaveLength(10);
  for (const place of places) {
    const selection = selectionAtPlace(doc, null, place as BlockPlace);
    expect(placeOfSelection(selection!, 1)).toEqual(place);
  }
});
