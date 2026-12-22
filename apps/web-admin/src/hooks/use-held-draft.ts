import { useState } from "react";
import type { ContentDraft } from "@/lib/cms/draft";
import type { TheirVersion } from "@/types/cms";

interface EditorText {
  draft: ContentDraft;
  /** The draft with the last key press in it. */
  newest: () => ContentDraft;
  /** Puts a text with someone else's changes in it on screen. */
  show: (merged: ContentDraft, theirs: TheirVersion) => void;
}

/**
 * The text to save. While `hold`, it is the one from when that began: the
 * server is getting other text, so a late change here must not be saved, kept
 * in the browser or warned about. Someone else's changes that come in
 * meanwhile do count, or the next save would take them out again.
 */
export function useHeldDraft({ draft, newest, show }: EditorText, hold: boolean): EditorText {
  const [held, setHeld] = useState<ContentDraft | null>(null);
  if (hold !== (held !== null)) setHeld(hold ? draft : null);
  if (!hold) return { draft, newest, show };

  const text = held ?? draft;
  return {
    draft: text,
    newest: () => text,
    show: (merged, theirs) => {
      setHeld(merged);
      show(merged, theirs);
    },
  };
}
