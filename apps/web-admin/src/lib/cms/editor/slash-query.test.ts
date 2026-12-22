import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { blocksFor } from "./blocks";
import { opensSlashMenu, slashSections } from "./slash-query";

const schema = getSchema(cmsExtensions(""));
const blocks = blocksFor("blog");
const labels = (query: string) =>
  slashSections(query, blocks).map((section) => [section.label, ...section.blocks.map((block) => block.label)]);

describe("slashSections", () => {
  test('shows every block under its group for a bare "/"', () => {
    expect(slashSections("", blocks).map((section) => section.label)).toEqual(["Text", "Structure", "Media"]);
    const shown = slashSections("", blocks).flatMap((section) => section.blocks);
    expect(shown).toHaveLength(blocks.length);
    expect(new Set(shown)).toEqual(new Set(blocks));
  });

  test("shows a challenge's own blocks as a group of their own", () => {
    expect(slashSections("", blocksFor("challenge")).at(-1)).toMatchObject({ label: "Challenge", blocks: { length: 4 } });
  });

  test("puts the best match on top once something is typed, whatever its group", () => {
    // "note" is the Note block by name; "h2" finds the Heading by its other name.
    expect(labels("note")[0]!.slice(0, 2)).toEqual([null, "Note"]);
    expect(labels("h2")).toEqual([[null, "Heading"]]);
  });

  test("has nothing to show when nothing matches", () => {
    expect(slashSections("foo", blocks)).toEqual([]);
  });
});

describe("opensSlashMenu", () => {
  const opens = (text: string, block = "paragraph", marks: DocNode["marks"] = undefined) => {
    const content = [{ type: "text", text, ...(marks ? { marks } : {}) }];
    const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: block, content }] });
    return opensSlashMenu(doc, 1 + text.indexOf("/"), 1 + text.length, blocks);
  };

  test("opens in text, on its own and with a word that matches", () => {
    expect(opens("/")).toBe(true);
    expect(opens("Then /quo")).toBe(true);
    expect(opens("/quo", "heading")).toBe(true);
    expect(opens("/quo", "paragraph", [{ type: "bold" }])).toBe(true);
  });

  test("stays shut in a code block and in inline code", () => {
    expect(opens("cd /", "codeBlock")).toBe(false);
    expect(opens("cd /", "paragraph", [{ type: "code" }])).toBe(false);
  });

  test("closes three letters after the first one that matches nothing", () => {
    // "quote" matches, "quotez" doesn't.
    expect(["/quote", "/quotez", "/quotezz", "/quotezzz"].map((text) => opens(text))).toEqual([true, true, true, true]);
    expect(opens("/quotezzzz")).toBe(false);
    expect(opens("/foo")).toBe(true);
    expect(opens("/usr/local/bin")).toBe(false);
  });
});
