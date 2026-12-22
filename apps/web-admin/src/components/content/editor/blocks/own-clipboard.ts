import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ownClipboardSerializer } from "@/lib/cms/editor/own-clipboard";

/** The editor a drag started in, until it ends in a drop. */
let dragSource: EditorView | null = null;

/**
 * Selects the block being dragged out of `source`. After a drop in another
 * editor (a guide's sections are separate ones) Tiptap deletes what is
 * selected in the first. A block can be dragged without being selected, and
 * then that was nothing, or some other text.
 */
function selectDragged(source: EditorView) {
  if (source.isDestroyed) return;
  // Set by ProseMirror when it isn't the selection that is dragged. Not in its types.
  const { node } = (source.dragging ?? {}) as { node?: NodeSelection };
  if (node) source.dispatch(source.state.tr.setSelection(NodeSelection.create(source.state.doc, node.from)));
}

/** Copying, cutting and dragging out of the editor, so that everything comes back when it lands in one again. */
export const OwnClipboard = Extension.create({
  name: "cmsOwnClipboard",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("cmsOwnClipboard"),
        props: {
          clipboardSerializer: ownClipboardSerializer(this.editor.schema),
          handleDOMEvents: {
            dragstart: (view) => {
              dragSource = view;
              return false;
            },
            // Not at the start: changing the page while a drag begins can cancel it.
            drop: (view) => {
              if (dragSource && dragSource !== view) selectDragged(dragSource);
              dragSource = null;
              return false;
            },
          },
        },
      }),
    ];
  },
});
