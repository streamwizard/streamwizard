import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { history, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { DocNode } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { randomFrom } from "./__fixtures__/random";
import { replaceText } from "./replace-text";

const schema = getSchema(cmsExtensions(""));
const paragraph = (text: string): DocNode => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });
const list = (...items: string[]): DocNode => ({ type: "bulletList", content: items.map((item) => ({ type: "listItem", content: [paragraph(item)] })) });
const node = (...content: DocNode[]): Node => schema.nodeFromJSON({ type: "doc", content });
const open = (doc: Node) => EditorState.create({ doc, plugins: [history()] });

describe("someone else's text in an open editor", () => {
  test("leaves a caret in another paragraph where it was", () => {
    const start = open(node(paragraph("One"), paragraph("Two"), paragraph("Three")));
    const state = start.apply(start.tr.setSelection(TextSelection.create(start.doc, 13)));
    const next = state.apply(replaceText(state, node(paragraph("One, longer"), paragraph("Two"), paragraph("Three")))!);
    expect(next.selection.$from.parent.textContent).toBe("Three");
    expect(next.selection.$from.parentOffset).toBe(state.selection.$from.parentOffset);
  });

  test("is nothing to do when it's the same", () => {
    expect(replaceText(open(node(paragraph("One"))), node(paragraph("One")))).toBeNull();
  });

  test("isn't undone, and what was typed before it still can be", () => {
    const start = open(node(paragraph("One"), paragraph("Two")));
    const typed = start.apply(start.tr.insertText("!", 4));
    let state = typed.apply(replaceText(typed, node(paragraph("One!"), paragraph("Theirs")))!);
    undo(state, (transaction) => void (state = state.apply(transaction)));
    expect(state.doc).toEqual(node(paragraph("One"), paragraph("Theirs")));
  });

  test("ends up exactly as it was written, whatever changed", () => {
    const random = randomFrom(692);
    const pick = <T,>(options: T[]) => options[Math.floor(random() * options.length)]!;
    const blocks = [paragraph("aa"), paragraph("aaa"), paragraph(""), list("a", "aa"), list("aa"), list("a", "a", "aa"),
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "aa" }] }, { type: "blockquote", content: [paragraph("aa"), paragraph("a")] },
      { type: "codeBlock", content: [{ type: "text", text: "aa" }] }] as DocNode[];
    const some = () => node(...Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick(blocks)));
    for (let round = 0; round < 2_000; round++) {
      const [before, after] = [some(), some()];
      const doc = replaceText(open(before), after)?.doc ?? before;
      expect(doc.eq(after), `${before} to ${after}`).toBe(true);
    }
  });
});
