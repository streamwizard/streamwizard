import type { Doc, DocMark, DocNode } from "../doc";
import { cleanPastedHtml } from "../paste-html";
import { markdownToHtml } from "./markdown-html";

// Markdown to a document without a browser. It takes the road of a paste in
// the editor (markdownToHtml, then cleanPastedHtml), so both read Markdown the
// same way. What is left to do here is small: that HTML is our own, with a
// fixed set of tags, every tag closed and all text escaped.
//
// Not a sanitizer: like any other document, the result goes through sanitizeDoc.

const TOKEN = /<(\/?)([a-z][a-z0-9]*)([^>]*)>|[^<]+/g;

const BLOCKS: Record<string, string> = {
  p: "paragraph",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  pre: "codeBlock",
  hr: "horizontalRule",
  blockquote: "blockquote",
  ul: "bulletList",
  ol: "orderedList",
  li: "listItem",
  table: "table",
  tr: "tableRow",
  th: "tableHeader",
  td: "tableCell",
};
const MARKS: Record<string, string> = { strong: "bold", em: "italic", s: "strike", code: "code", a: "link" };

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&" };
const decode = (text: string) => text.replace(/&(?:lt|gt|quot|amp);/g, (entity) => ENTITIES[entity]!);

const attribute = (attrs: string, name: string) => {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
  return value === undefined ? null : decode(value);
};

function startBlock(tag: string, attrs: string): DocNode {
  const node: DocNode = { type: BLOCKS[tag]!, content: [] };
  if (tag[0] === "h" && tag !== "hr") node.attrs = { level: Number(tag[1]) };
  if (tag === "ol") node.attrs = { start: Number(attribute(attrs, "start") ?? 1) };
  if (tag === "hr") delete node.content;
  return node;
}

export interface MarkdownDoc {
  doc: Doc;
  /** The address of every image. Pictures come from the media library, so none of them is in the document. */
  images: string[];
}

export function markdownToDoc(markdown: string): MarkdownDoc {
  const { html, report } = cleanPastedHtml(markdownToHtml(markdown));
  const doc: Doc = { type: "doc", content: [] };
  const parents: DocNode[] = [doc as DocNode];
  const marks: DocMark[] = [];

  const add = (node: DocNode) => {
    parents.at(-1)!.content!.push(node);
  };
  for (const [token, slash, tag, attrs = ""] of html.matchAll(TOKEN)) {
    const parent = parents.at(-1)!;
    const inCode = parent.type === "codeBlock";
    if (!tag) {
      const text = decode(token);
      add(marks.length > 0 ? { type: "text", text, marks: [...marks] } : { type: "text", text });
    } else if (tag === "br") {
      add({ type: "hardBreak" });
    } else if (inCode && tag === "code") {
      const language = /\slanguage-(\S+)/.exec(` ${attribute(attrs, "class") ?? ""}`)?.[1];
      if (!slash) parent.attrs = { language: language ?? null };
    } else if (tag in MARKS) {
      if (slash) marks.pop();
      else marks.push(tag === "a" ? { type: "link", attrs: { href: attribute(attrs, "href") } } : { type: MARKS[tag]! });
    } else if (tag in BLOCKS) {
      if (slash) {
        parents.pop();
        // A cell holds blocks, and Markdown only has its text.
        if (tag === "th" || tag === "td") parent.content = [{ type: "paragraph", content: parent.content }];
      } else {
        const node = startBlock(tag, attrs);
        add(node);
        if (node.content) parents.push(node);
      }
    }
  }
  return { doc, images: report.images };
}
