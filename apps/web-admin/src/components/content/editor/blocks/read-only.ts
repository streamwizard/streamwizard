import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

/**
 * ProseMirror only keeps the keyboard and the mouse out of an editor that isn't
 * editable: a command from a button, a dialog or Undo still changes it. This
 * stops those too. Text the draft got from somewhere else (use-outside-text)
 * still comes in, marked as not being an edit.
 */
export const ReadOnly = Extension.create({
  name: "cmsReadOnly",
  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        filterTransaction: (transaction) =>
          !transaction.docChanged || editor.options.editable || transaction.getMeta("preventUpdate") === true,
      }),
    ];
  },
});
