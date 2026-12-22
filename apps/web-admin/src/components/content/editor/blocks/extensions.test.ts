import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { DOMParser } from "@tiptap/pm/model";
import { Window } from "happy-dom";
import { CHALLENGE_BLOCKS, cleanPastedHtml, sanitizeDoc, type Doc, type DocNode } from "@repo/cms";
import { isOwnClipboard, ownClipboardSerializer } from "@/lib/cms/editor/own-clipboard";
import { cmsExtensions } from "./extensions";
import { isReadableDraft } from "./readable";

// Copy, cut and dragging between two editors turn a post into HTML and back.
// Every block has to survive that, or normal editing loses content. A new
// block or attribute fails here until EVERYTHING has an example of it.

// A challenge's body: the standard blocks and the challenge ones.
const schema = getSchema(cmsExtensions("", { challenge: true }));
const { document } = new Window();

const text = (value: string, ...marks: DocNode["marks"] & object): DocNode =>
  marks.length ? { type: "text", text: value, marks } : { type: "text", text: value };
const p = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const doc = (...content: DocNode[]): Doc => ({ type: "doc", content });

const IMAGE = {
  assetId: "22222222-2222-4222-8222-222222222222",
  alt: 'A "cat" & <dog>',
  decorative: true,
  caption: "Taken on stream",
  src: "https://cdn.example.com/a.webp",
  width: 1200,
  height: 800,
  size: 50,
  align: "left",
};

const CHALLENGE: DocNode[] = [
  {
    type: CHALLENGE_BLOCKS.download,
    attrs: {
      releaseSlug: "random-letter-blocks",
      loader: "fabric",
      minecraftVersion: "26.4.1",
      links: { modrinth: "https://modrinth.com/mod/x" },
    },
  },
  { type: CHALLENGE_BLOCKS.quickStart, attrs: { steps: [{ title: "Drop it in `mods`", body: 'A "quoted" <step>.' }] } },
  { type: CHALLENGE_BLOCKS.commands, attrs: { commands: [{ command: "/challenge start", description: "Starts." }] } },
  {
    type: CHALLENGE_BLOCKS.settings,
    attrs: {
      settings: [{ category: "round", name: "play-seconds", default: "60", description: "", config_key: "round.play" }],
    },
  },
];

/** One of every standard block and mark, with every attribute set to something else than its default. */
const STANDARD: DocNode[] = [
  { type: "heading", attrs: { level: 3, anchor: "an-older-name" }, content: [text("Start here")] },
  p(
    text("Bold", { type: "bold" }),
    text("italic", { type: "italic" }),
    text("gone", { type: "strike" }),
    text("code", { type: "code" }),
    { type: "hardBreak" },
    text("link", { type: "link", attrs: { href: "https://example.com/x" } }),
  ),
  { type: "image", attrs: IMAGE },
  { type: "callout", attrs: { variant: "warning" }, content: [p(text("Careful."))] },
  { type: "embed", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } },
  { type: "bulletList", content: [{ type: "listItem", content: [p(text("One"))] }] },
  { type: "orderedList", attrs: { start: 4 }, content: [{ type: "listItem", content: [p(text("Four"))] }] },
  { type: "blockquote", content: [p(text("Quote"))] },
  { type: "codeBlock", attrs: { language: "lua" }, content: [text("if a < b then\n  go()\nend")] },
  { type: "horizontalRule" },
  {
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          { type: "tableHeader", attrs: { colspan: 2, rowspan: 2 }, content: [p(text("Head"))] },
          { type: "tableCell", attrs: { colspan: 3, rowspan: 2 }, content: [p(text("A"))] },
        ],
      },
      { type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [p(text("B"))] }] },
    ],
  },
  p(text("The end.")),
];

const EVERYTHING = doc(...STANDARD, ...CHALLENGE, p(text("Bye.")));

/** Attributes Tiptap adds that a post never stores: sanitizeDoc drops them. */
const NOT_STORED = new Set([
  "orderedList.type",
  "tableHeader.colwidth",
  "tableHeader.align",
  "tableCell.colwidth",
  "tableCell.align",
]);

/** What the clipboard holds after copying `content`. */
function copy(content: Doc): string {
  const holder = document.createElement("div");
  const fragment = schema.nodeFromJSON(content).content;
  holder.appendChild(ownClipboardSerializer(schema).serializeFragment(fragment, { document: document as never }) as never);
  return holder.innerHTML;
}

/** What the editor makes of clipboard HTML, as it would be stored. */
function paste(html: string): Doc {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  return sanitizeDoc(DOMParser.fromSchema(schema).parse(holder as never).toJSON()).doc;
}

const stored = (content: Doc) => sanitizeDoc(content).doc;

describe("copying inside the editor", () => {
  test("every block and mark comes back unchanged", () => {
    expect(paste(copy(EVERYTHING))).toEqual(stored(EVERYTHING));
  });

  test("the example has every block, mark and attribute the editor knows", () => {
    const nodes = new Set<string>(["doc"]);
    const marks = new Set<string>();
    const changed = new Set<string>();
    schema.nodeFromJSON(EVERYTHING).descendants((node) => {
      nodes.add(node.type.name);
      node.marks.forEach((mark) => marks.add(mark.type.name));
      for (const [name, value] of Object.entries(node.attrs)) {
        if (value !== node.type.spec.attrs?.[name]?.default) changed.add(`${node.type.name}.${name}`);
      }
    });
    const attributes = Object.values(schema.nodes).flatMap((type) =>
      Object.keys(type.spec.attrs ?? {}).map((name) => `${type.name}.${name}`),
    );
    expect(Object.keys(schema.nodes).filter((name) => !nodes.has(name))).toEqual([]);
    expect(Object.keys(schema.marks).filter((name) => !marks.has(name))).toEqual([]);
    expect(attributes.filter((name) => !changed.has(name) && !NOT_STORED.has(name))).toEqual([]);
  });

  test("a block copied on its own comes back too", () => {
    for (const block of EVERYTHING.content) {
      const html = copy(doc(block));
      expect(isOwnClipboard(html)).toBe(true);
      expect(paste(html)).toEqual(stored(doc(block)));
    }
  });

  test("only the first element carries the mark", () => {
    expect(copy(EVERYTHING).split('data-sw-cms="1"')).toHaveLength(2);
  });
});

describe("HTML from somewhere else", () => {
  test("isn't taken for our own, other ProseMirror editors included", () => {
    expect(isOwnClipboard('<p data-pm-slice="1 1 []">Hello</p>')).toBe(false);
    expect(isOwnClipboard("<p>data-sw-cms</p>")).toBe(false);
  });

  test("a block with attributes that don't hold up is left out", () => {
    const html = [
      '<figure data-cms-image="{}"><img src="https://example.com/x.png"></figure>',
      '<figure data-cms-image="not json"></figure>',
      '<div data-embed="youtube" data-id="../nope"></div>',
      "<p>Kept</p>",
    ].join("");
    expect(paste(html).content).toEqual([p(text("Kept"))]);
  });

  test("a mail's lines don't run into each other", () => {
    const mail = "<div>First line<div>Second line</div><div><br></div><div>Third line</div></div>";
    expect(paste(cleanPastedHtml(mail).html).content).toEqual([
      p(text("First line")),
      p(text("Second line")),
      p(text("Third line")),
    ]);
  });

  test("a heading, a list item and a cell written with a div keep their kind", () => {
    const page = "<h2><div>Title</div></h2><ul><li><div>Item</div></li></ul><table><tr><th><div>Head</div></th></tr></table>";
    expect(paste(cleanPastedHtml(page).html).content.map((node) => node.type)).toEqual(["heading", "bulletList", "table"]);
  });

  test("still loses its images in the cleaner", () => {
    expect(cleanPastedHtml('<p>Hi <img src="https://example.com/x.png"></p>').report.images).toHaveLength(1);
  });
});

describe("isReadableDraft", () => {
  const section = (body: Doc) => ({ id: "s", title: "", anchor: null, body });

  test("reads everything the editor can write, and an empty post", () => {
    expect(isReadableDraft("guide", { body: doc(...STANDARD), sections: [section(doc(...STANDARD))] })).toBe(true);
    expect(isReadableDraft("challenge", { body: EVERYTHING, sections: [] })).toBe(true);
    expect(isReadableDraft("guide", { body: doc(), sections: [section(doc())] })).toBe(true);
  });

  test("refuses a block or mark this version doesn't have, in the body or a section", () => {
    const unknownBlock = doc(p(text("One.")), { type: "modCard", attrs: { slug: "x" } });
    const unknownMark = doc(p(text("One.", { type: "highlight" })));
    expect(isReadableDraft("challenge", { body: unknownBlock, sections: [] })).toBe(false);
    expect(isReadableDraft("blog", { body: unknownMark, sections: [] })).toBe(false);
    expect(isReadableDraft("guide", { body: doc(), sections: [section(unknownBlock)] })).toBe(false);
  });

  test("refuses challenge blocks where the editor doesn't have them", () => {
    expect(isReadableDraft("blog", { body: doc(...CHALLENGE), sections: [] })).toBe(false);
    expect(isReadableDraft("guide", { body: doc(), sections: [section(doc(...CHALLENGE))] })).toBe(false);
  });

  test("what is shown instead is readable", () => {
    const { doc: shown } = sanitizeDoc(doc(p(text("One.")), { type: "modCard" }, p(text("Two."))));
    expect(isReadableDraft("blog", { body: shown, sections: [] })).toBe(true);
    expect(shown.content).toEqual([p(text("One.")), p(text("Two."))]);
  });
});
