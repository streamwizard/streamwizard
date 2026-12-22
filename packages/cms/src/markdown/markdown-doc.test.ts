import { describe, expect, it } from "bun:test";
import { sanitizeDoc, type DocNode } from "../doc";
import { markdownToDoc } from "./markdown-doc";

const content = (markdown: string) => {
  const { doc, issues } = sanitizeDoc(markdownToDoc(markdown).doc);
  expect(issues).toEqual([]);
  return doc.content;
};
const text = (value: string, ...marks: string[]): DocNode =>
  marks.length ? { type: "text", text: value, marks: marks.map((type) => ({ type })) } : { type: "text", text: value };
const paragraph = (...children: DocNode[]): DocNode => ({ type: "paragraph", content: children });

describe("markdownToDoc", () => {
  it("reads text with formatting, links and line breaks", () => {
    expect(content("Set **the _bitrate_** to `6000` & go.  \nSee [the *docs*](https://example.com/?a=1&b=2).")).toEqual([
      paragraph(
        text("Set "),
        text("the ", "bold"),
        text("bitrate", "bold", "italic"),
        text(" to "),
        text("6000", "code"),
        text(" & go."),
        { type: "hardBreak" },
        text("See "),
        { type: "text", text: "the ", marks: [{ type: "link", attrs: { href: "https://example.com/?a=1&b=2" } }] },
        {
          type: "text",
          text: "docs",
          marks: [{ type: "link", attrs: { href: "https://example.com/?a=1&b=2" } }, { type: "italic" }],
        },
        text("."),
      ),
    ]);
  });

  it("gives headings the levels a page has, like a paste", () => {
    const levels = (markdown: string) => content(markdown).map((node) => node.attrs?.level);
    expect(levels("# One\n\n## Two\n\n#### Four")).toEqual([2, 3, 4]);
    expect(levels("## Two\n\n###### Six")).toEqual([2, 4]);
  });

  it("reads lists in lists, with their number", () => {
    expect(content("3. Three\n   - Inside\n4. Four")).toEqual([
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          {
            type: "listItem",
            content: [
              paragraph(text("Three")),
              { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("Inside"))] }] },
            ],
          },
          { type: "listItem", content: [paragraph(text("Four"))] },
        ],
      },
    ]);
  });

  it("keeps code as it was written", () => {
    expect(content('```ts\nconst a = "<b>" && 1;\n\n# not a heading\n```\n\n---\n\n> Quote')).toEqual([
      {
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [text('const a = "<b>" && 1;\n\n# not a heading')],
      },
      { type: "horizontalRule" },
      { type: "blockquote", content: [paragraph(text("Quote"))] },
    ]);
  });

  it("reads tables", () => {
    const [table] = content("| A | B |\n| --- | --- |\n| 1 | **2** |");
    const rows = table!.content!.map((row) => row.content!.map((cell) => [cell.type, cell.content]));
    expect(rows).toEqual([
      [
        ["tableHeader", [paragraph(text("A"))]],
        ["tableHeader", [paragraph(text("B"))]],
      ],
      [
        ["tableCell", [paragraph(text("1"))]],
        ["tableCell", [paragraph(text("2", "bold"))]],
      ],
    ]);
  });

  it("leaves HTML as text, and images out", () => {
    const { doc, images } = markdownToDoc("A <b>b</b>\n\n![x](https://example.com/x.png)");
    expect(doc.content[0]).toEqual(paragraph(text("A <b>b</b>")));
    expect(images).toEqual(["https://example.com/x.png"]);
  });
});
