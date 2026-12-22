import type { Node } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

/**
 * Puts another document in an open editor and touches only the part that
 * differs, so a caret elsewhere stays where it is. Not something to undo:
 * someone else wrote it. Null when it's the same already.
 */
export function replaceText(state: EditorState, next: Node): Transaction | null {
  const start = state.doc.content.findDiffStart(next.content);
  if (start === null) return null;
  const end = state.doc.content.findDiffEnd(next.content)!;
  // In "aa" to "aaa" both ends find the same letters.
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  const part = state.tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
  // Fitting a part in can close a list or a table in another way than it was written.
  const whole = part.doc.eq(next) ? part : state.tr.replaceWith(0, state.doc.content.size, next.content);
  return whole.setMeta("addToHistory", false);
}
