import type { Node as PMNode } from "@tiptap/pm/model";
import { straightQuotes } from "@repo/cms/quotes";

/** The text in an editor as one string, and where in the document each character of it is. */
export interface PostText {
  /** As it reads: a line break between blocks, and never two spaces in a row. */
  shown: string;
  /** The same to search in, on one line and with straight quotes. Each character is at the same index. */
  plain: string;
  positions: number[];
}

// A document never changes, a new one takes its place. Every comment looks in the same one.
const known = new WeakMap<PMNode, PostText>();

export function postText(doc: PMNode): PostText {
  const before = known.get(doc);
  if (before) return before;

  const shown: string[] = [];
  const positions: number[] = [];
  const space = (kind: " " | "\n", pos: number) => {
    const last = shown.at(-1);
    if (last === " " || last === "\n") {
      if (kind === "\n") shown[shown.length - 1] = kind;
    } else if (last !== undefined) {
      shown.push(kind);
      positions.push(pos);
    }
  };
  doc.descendants((node, pos) => {
    // A new block, an image, a line break.
    if (!node.isText) return space("\n", pos);
    const text = node.text!;
    for (let index = 0; index < text.length; index++) {
      const character = text[index]!;
      if (/\s/.test(character)) space(character === "\n" ? "\n" : " ", pos + index);
      else {
        shown.push(character);
        positions.push(pos + index);
      }
    }
  });

  const text = shown.join("");
  const found = { shown: text, plain: straightQuotes(text).replaceAll("\n", " "), positions };
  known.set(doc, found);
  return found;
}
