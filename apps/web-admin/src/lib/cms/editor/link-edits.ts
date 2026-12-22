import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { caretOf } from "@/lib/cms/editor/caret";

// What the link dialog does to the text.

export interface LinkPlace {
  /** Where the link the caret is in goes now. Null when there is none. */
  href: string | null;
  /** Nothing is selected and there is no link yet, so the link needs words of its own. */
  needsText: boolean;
}

/** False where a link can't go: in a code block, or while an image or video is selected. */
export function canLink(state: EditorState): boolean {
  if (state.selection instanceof NodeSelection) return false;
  const { parent } = caretOf(state);
  return !parent.inlineContent || parent.type.allowsMarkType(state.schema.marks.link!);
}

export function linkPlace(state: EditorState): LinkPlace {
  const { from, to, empty } = state.selection;
  const marks = empty ? (state.storedMarks ?? caretOf(state).marks()) : [];
  let href: string | null = null;
  for (const mark of marks) if (mark.type.name === "link") href = String(mark.attrs.href ?? "");
  if (!empty)
    state.doc.nodesBetween(from, to, (node) => {
      const link = node.marks.find((mark) => mark.type.name === "link");
      if (link) href ??= String(link.attrs.href ?? "");
    });
  return { href, needsText: href === null && !state.doc.textBetween(from, to).trim() };
}

/** Links the selected words, or changes the whole link the caret is in. */
export function setLink(editor: Editor, href: string): void {
  const { from, to, empty } = editor.state.selection;
  const chain = editor.chain().focus();
  if (empty) chain.extendMarkRange("link").setLink({ href }).setTextSelection(from).run();
  else chain.setLink({ href }).setTextSelection({ from, to }).run();
}

/** The whole link, also when only the caret is in it. */
export function removeLink(editor: Editor): void {
  editor.chain().focus().unsetLink().run();
}

/** Adds `text` as a link at the caret. What is typed after it isn't part of the link. */
export function insertLink(editor: Editor, href: string, text: string): void {
  editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const link = state.schema.marks.link!;
      const $caret = caretOf(tr);
      // Bold stays bold. Inline code can't hold a link, so that one is left behind.
      const marks = (state.storedMarks ?? $caret.marks()).filter((mark) => !mark.type.excludes(link));
      const node = state.schema.text(text, [...marks, link.create({ href })]);
      const { from, to } = tr.selection instanceof TextSelection ? tr.selection : { from: $caret.pos, to: $caret.pos };
      tr.replaceWith(from, to, node)
        .setSelection(TextSelection.create(tr.doc, from + text.length))
        .setStoredMarks(marks)
        .scrollIntoView();
      return true;
    })
    .run();
}
