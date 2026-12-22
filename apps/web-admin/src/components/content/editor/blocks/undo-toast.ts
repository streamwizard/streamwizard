import type { Editor } from "@tiptap/core";
import { toast } from "sonner";

/** Long enough to read, and to reach the button. */
export const UNDO_MS = 10_000;

/**
 * Says what just happened, with a button that takes it back. It goes away at
 * the next edit, because undo would take that one back instead. The change has
 * to be a step of its own in the history (closeHistory).
 */
export function offerUndo(editor: Editor, message: string, label = "Undo", afterwards?: () => void) {
  const id = toast.message(message, {
    duration: UNDO_MS,
    action: {
      label,
      onClick: () => {
        if (editor.isDestroyed) return;
        editor.commands.undo();
        afterwards?.();
        editor.view.focus();
      },
    },
  });
  const hide = () => {
    editor.off("update", hide);
    toast.dismiss(id);
  };
  editor.on("update", hide);
}
