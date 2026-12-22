import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { moveOut } from "@/lib/cms/editor/move-out";
import { ownClipboardSerializer } from "@/lib/cms/editor/own-clipboard";

/** The editor a drag started in, until it ends in a drop. */
let dragSource: EditorView | null = null;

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
              if (dragSource && dragSource !== view) moveOut(dragSource, view);
              dragSource = null;
              return false;
            },
          },
        },
        // The block handle sits beside the editor, so its drags don't pass the
        // handlers above, and ProseMirror doesn't see them end either.
        view: (view) => {
          const fromHandle = (event: DragEvent) =>
            event.target instanceof Node &&
            !view.dom.contains(event.target) &&
            Boolean(view.dom.parentElement?.contains(event.target));
          const onStart = (event: DragEvent) => {
            if (!view.dragging || !event.dataTransfer || !fromHandle(event)) return;
            dragSource = view;
            const { dom, text } = view.serializeForClipboard(view.dragging.slice);
            event.dataTransfer.setData("text/html", dom.innerHTML);
            event.dataTransfer.setData("text/plain", text);
          };
          const onEnd = (event: DragEvent) => {
            // Dropped nowhere: the next drop isn't this one.
            if (dragSource === view) dragSource = null;
            if (fromHandle(event)) view.dragging = null;
          };
          window.addEventListener("dragstart", onStart);
          window.addEventListener("dragend", onEnd);
          return {
            destroy: () => {
              window.removeEventListener("dragstart", onStart);
              window.removeEventListener("dragend", onEnd);
            },
          };
        },
      }),
    ];
  },
});
