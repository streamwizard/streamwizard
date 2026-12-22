import { describe, expect, it } from "bun:test";
import { everyBlock } from "../__fixtures__/every-block";
import { AGENT_MARKDOWN_MAX, plainTextProblem, readAgentText } from "./agent-text";

const messages = (input: unknown) => {
  const { doc, problems } = readAgentText(input, "body");
  expect(doc === null).toBe(problems.length > 0);
  for (const { where } of problems) expect(where).toBe("body");
  return problems.map(({ message }) => message);
};
const doc = (...content: unknown[]) => ({ type: "doc", content });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (value: string, ...marks: unknown[]) => ({ type: "text", text: value, marks });

describe("readAgentText", () => {
  it("takes Markdown and our own format, as the same document", () => {
    const fromMarkdown = readAgentText("## Setup\n\nUse `<b>` and a < b.", "body");
    const own = doc(
      { type: "heading", attrs: { level: 2 }, content: [text("Setup")] },
      paragraph(text("Use "), text("<b>", { type: "code" }), text(" and a < b.")),
    );
    expect(fromMarkdown.problems).toEqual([]);
    expect(readAgentText(own, "body")).toEqual(fromMarkdown);
  });

  it("takes every block the editor has, but the challenge ones", () => {
    const blocks = everyBlock().filter(({ type }) => !type.startsWith("challenge"));
    const { doc: read, problems } = readAgentText(doc(...blocks), "body");
    expect(problems).toEqual([]);
    expect(read!.content.map(({ type }) => type)).toEqual(blocks.map(({ type }) => type));
  });

  it("refuses raw HTML, in both", () => {
    for (const html of ["<script>alert(1)</script>", '<img src=x onerror="a()">', "a <b>bold</b> word", "<!-- note -->", "<br/>"]) {
      expect(messages(html)[0]).toStartWith("Raw HTML isn't allowed.");
      expect(messages(doc(paragraph(text(html))))[0]).toStartWith("Raw HTML isn't allowed.");
    }
    expect(messages("```html\n<b>shown as code</b>\n```")).toEqual([]);
    // In pieces: the formatting splits the tag into separate texts.
    expect(messages('<a title="*x*">')[0]).toStartWith("Raw HTML isn't allowed.");
  });

  it("refuses unsafe links, in both", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "//other.example/x", "vbscript:x"]) {
      expect(messages(`See [this](${href}).`).join()).toContain("only http(s), mailto and site links are allowed");
      expect(messages(doc(paragraph(text("this", { type: "link", attrs: { href } })))).join()).toContain("Link removed");
    }
    expect(messages("[a](https://example.com) [b](/guides/x) [c](#setup) [d](mailto:a@example.com)")).toEqual([]);
  });

  it("refuses blocks and formatting it doesn't know", () => {
    expect(messages(doc({ type: "iframe", attrs: { src: "https://x.example" } }))).toEqual([
      'Unknown block "iframe" removed. (at 0)',
    ]);
    expect(messages(doc(paragraph(text("a", { type: "underline" }))))[0]).toContain('Unknown mark "underline"');
    expect(messages(doc({ type: "embed", attrs: { provider: "youtube", id: "<script>" } }))[0]).toContain('"embed" is missing');
    expect(messages(doc({ type: "challengeCommands", attrs: {} }))).toEqual(["Challenge blocks can only be added in the editor."]);
  });

  it("says so where the editor would quietly leave something out", () => {
    for (const lost of [
      doc("text"),
      doc({ content: [] }),
      doc(paragraph({ type: "text", text: "" })),
      doc(paragraph({ type: "text" })),
      doc({ type: "bulletList", content: [] }),
      doc({ type: "codeBlock", content: [{ type: "hardBreak" }, { type: "image" }] }),
      { type: "doc", content: "text" },
    ])
      expect(messages(lost)).toHaveLength(1);
    expect(messages("[`code`](https://example.com)")).toEqual(['Code can\'t be a link: "code".']);
  });

  it("refuses what isn't a document", () => {
    for (const other of [null, 4, [], {}, { type: "paragraph" }]) expect(messages(other)[0]).toStartWith("Send Markdown as text");
    expect(messages({ type: "doc", attrs: { v: 999 }, content: [] })[0]).toStartWith("This format is newer");
  });

  it("leaves pictures to the media library", () => {
    expect(messages("![Shot](https://x.example/a.png)")[0]).toStartWith("Markdown can't hold an image (https://x.example/a.png)");
    const attrs = { assetId: "aaaaaaaa-0000-4000-8000-000000000001", alt: "Shot", src: "https://x.example/a.png", width: 9, height: 9 };
    const { doc: read } = readAgentText(doc({ type: "blockquote", content: [{ type: "image", attrs }] }), "body");
    expect(read!.content[0]!.content![0]!.attrs).toEqual({ assetId: attrs.assetId, alt: "Shot", decorative: false, caption: null });
  });

  it("has a size limit", () => {
    expect(messages("a\n".repeat(AGENT_MARKDOWN_MAX))[0]).toContain("Up to 100000 fit");
    expect(messages("a".repeat(5_001))[0]).toStartWith("Line 1 is too long");
    expect(messages("word word word\n".repeat(400))[0]).toStartWith("A paragraph can have up to 5000");
    expect(messages(doc(...Array.from({ length: 20_001 }, () => ({ type: "horizontalRule" }))))[0]).toStartWith("Document is too large");
    let deep: unknown = paragraph(text("a"));
    for (let i = 0; i < 5_000; i++) deep = { type: "blockquote", content: [deep] };
    expect(messages(doc(deep))[0]).toStartWith("Content nested too deep");
    expect(messages(">".repeat(4_000) + " a")[0]).toStartWith("Content nested too deep");
  });

  it("refuses invisible characters", () => {
    for (const hidden of ["a\u0000b", "a\u0001 b", "a\u202eb", "a\ud83d"]) {
      expect(messages(hidden)).toEqual(["Take out the invisible control characters."]);
      expect(messages(doc(paragraph(text(hidden))))).toEqual(["Take out the invisible control characters."]);
      expect(plainTextProblem(hidden)).toBe("Take out the invisible control characters.");
    }
    expect(plainTextProblem("Émile's 🎉 <3 setup & a < b")).toBeNull();
    expect(plainTextProblem("A <b>title</b>")).toBe("Raw HTML isn't allowed here.");
  });

  it("lists every problem once, up to twenty", () => {
    expect(messages("<b> [x](javascript:a) <b>")).toHaveLength(2);
    expect(messages(Array.from({ length: 30 }, (_, i) => `<x${i}>`).join("\n\n"))).toHaveLength(20);
  });
});
