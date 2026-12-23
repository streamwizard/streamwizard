import { Extension, type Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";

// Taking back what the editor made of the text while it was typed: "## " to a
// heading, a quote to a curly one. Undo does that, and so does Backspace right
// after it. Tiptap's own undoInputRule forgets the rule as soon as anything is
// added to it, like the empty line below a heading at the end of a post.

const key = new PluginKey<boolean>("cmsUndoRule");

/** Marks a transaction as one of those. Tiptap marks its own the same way. */
export const asRule = (tr: Transaction): Transaction => closeHistory(tr).setMeta("inputRule", true);

/** Brings back what was typed, when that was the last thing that happened. */
export const undoRule = (editor: Editor): boolean => key.getState(editor.state) === true && editor.commands.undo();

export const UndoRule = Extension.create({
  name: "cmsUndoRule",
  // Before anything that handles typed text.
  priority: 1000,

  addProseMirrorPlugins() {
    return [
      new Plugin<boolean>({
        key,
        state: {
          init: () => false,
          apply: (tr, last) => {
            if (tr.getMeta("inputRule")) return true;
            // What another plugin adds to it belongs to it.
            if (tr.getMeta("appendedTransaction")) return last;
            return last && !tr.docChanged && !tr.selectionSet;
          },
        },
        props: {
          // What is typed next is a step of its own, or undoing that would also take back the rule.
          handleTextInput: (view) => {
            if (key.getState(view.state)) view.dispatch(closeHistory(view.state.tr));
            return false;
          },
        },
      }),
    ];
  },
});
