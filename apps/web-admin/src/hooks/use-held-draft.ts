import { useState } from "react";
import type { ContentDraft } from "@/lib/cms/draft";

/**
 * The draft to save. While `hold`, it is the one from when that began: the
 * server is getting other text, so a late change here must not be saved, kept
 * in the browser or warned about.
 */
export function useHeldDraft(draft: ContentDraft, hold: boolean): ContentDraft {
  const [held, setHeld] = useState<ContentDraft | null>(null);
  if (hold !== (held !== null)) setHeld(hold ? draft : null);
  return hold ? (held ?? draft) : draft;
}
