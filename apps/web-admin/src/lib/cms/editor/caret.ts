import type { ResolvedPos } from "@tiptap/pm/model";
import { AllSelection, type EditorState } from "@tiptap/pm/state";

/** Where the caret is, or where a selection starts. A new, empty post is selected as a whole until something is typed in it. */
export function caretOf({ doc, selection }: Pick<EditorState, "doc" | "selection">): ResolvedPos {
  const untouched = selection instanceof AllSelection && doc.childCount === 1 && doc.content.size === 2;
  return untouched ? doc.resolve(1) : selection.$from;
}
