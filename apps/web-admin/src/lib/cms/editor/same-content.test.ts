import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { sameContent } from "./same-content";

const schema = getSchema(cmsExtensions(""));
const p = (text = ""): DocNode => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const image: DocNode = { type: "image", attrs: { alt: "A cat" } };
const doc = (...content: DocNode[]) => schema.nodeFromJSON({ type: "doc", content });

describe("sameContent", () => {
  test("ignores the empty paragraph a click adds to an empty post or under an image", () => {
    expect(sameContent(doc(), doc(p()))).toBe(true);
    expect(sameContent(doc(p("A"), image), doc(p("A"), image, p()))).toBe(true);
    expect(sameContent(doc(p("A"), p(), p()), doc(p("A")))).toBe(true);
  });

  test("sees a change in the text, an attribute or an empty line in the middle", () => {
    expect(sameContent(doc(p("A")), doc(p("AB")))).toBe(false);
    expect(sameContent(doc(p("A")), doc())).toBe(false);
    expect(sameContent(doc(image), doc({ type: "image", attrs: { alt: "A dog" } }))).toBe(false);
    expect(sameContent(doc(p("A"), p("B")), doc(p("A"), p(), p("B")))).toBe(false);
  });

  test("sees an empty heading or list at the end", () => {
    expect(sameContent(doc(p("A")), doc(p("A"), { type: "heading", attrs: { level: 2 } }))).toBe(false);
  });
});
