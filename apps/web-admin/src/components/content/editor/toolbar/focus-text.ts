import { useRef } from "react";
import type { Editor } from "@tiptap/react";

/** Back to the text, with the selection as it was and without the page jumping. */
export const focusText = (editor: Editor) => editor.commands.focus(null, { scrollIntoView: false });

/**
 * Where focus goes when a menu in a toolbar closes: to the text after a pick,
 * so the writer can type on, and to the button after Esc, as menus do.
 */
export function useMenuToText(editor: Editor) {
  const picked = useRef(false);
  return {
    onOpenChange: (open: boolean) => {
      if (open) picked.current = false;
    },
    onPick: () => {
      picked.current = true;
    },
    onCloseAutoFocus: (event: Event) => {
      if (!picked.current) return;
      event.preventDefault();
      focusText(editor);
    },
  };
}
