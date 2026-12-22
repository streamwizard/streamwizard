// What one screen leaves for the editor that opens next: the compare page, or
// the editor itself before it opens again on other text. Kept in this tab
// only, and not in the address: a link must never change a draft.

export interface Handoff {
  /** The draft was put back to what is on the site. */
  kind: "discarded";
  /** The version to go back to. Null when nothing was different. */
  keptRevisionId: string | null;
  notes: string[];
}

const waiting = new Map<string, Handoff>();

export function leaveForEditor(contentId: string, handoff: Handoff): void {
  waiting.set(contentId, handoff);
}

/** What was left for this post, one time. */
export function takeHandoff(contentId: string): Handoff | null {
  const handoff = waiting.get(contentId) ?? null;
  waiting.delete(contentId);
  return handoff;
}
