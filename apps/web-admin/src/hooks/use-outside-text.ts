"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import type { Editor } from "@tiptap/react";
import type { Doc } from "@repo/cms";
import { replaceText } from "@/lib/cms/editor/replace-text";

/**
 * An editor owns its text, so the draft normally only repeats what was typed
 * in it. When the draft gets a text from somewhere else, someone else's save,
 * this shows it. Returns what to call with every text the editor gives out.
 */
export function useOutsideText(editor: Editor | null, text: Doc): (own: Doc) => void {
  const shown = useRef(text);
  const typed = useRef(new WeakSet<Doc>());

  // Before the next key press, which would write the old text back.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || text === shown.current) return;
    shown.current = text;
    if (typed.current.has(text)) return;
    const transaction = replaceText(editor.state, editor.schema.nodeFromJSON(text));
    if (transaction) editor.view.dispatch(transaction.setMeta("preventUpdate", true));
  }, [editor, text]);

  return useCallback((own) => void typed.current.add(own), []);
}
