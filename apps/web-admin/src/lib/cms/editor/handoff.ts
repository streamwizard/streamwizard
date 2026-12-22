import type { Part } from "@/lib/cms/editor/bring-back";
import type { DraftImages } from "@/lib/cms/media/draft-images";

// What one screen leaves for the editor that opens next: the compare page, or
// the editor itself before it opens again on other text. Kept in this tab
// only, and not in the address: a link must never change a draft.

interface Discarded {
  /** The draft was put back to what is on the site. */
  kind: "discarded";
  /** The version to go back to. Null when nothing was different. */
  keptRevisionId: string | null;
  notes: string[];
}

export interface PartToBringBack {
  /** One part of an older version has to go into the draft. */
  kind: "part";
  part: Part;
  /** What the person calls it: "Body", 'Section "Install OBS"'. */
  label: string;
  /** When that version was made. Null for the one on the site. */
  versionOf: string | null;
  /** The cover or social image in it. */
  images: DraftImages;
}

export type Handoff = Discarded | PartToBringBack;

/** An editor that opens later than this was opened for something else. */
const MAX_AGE_MS = 60_000;

const waiting = new Map<string, { handoff: Handoff; at: number }>();

export function leaveForEditor(contentId: string, handoff: Handoff): void {
  waiting.set(contentId, { handoff, at: Date.now() });
}

/** What was left for this post, one time. */
export function takeHandoff<K extends Handoff["kind"]>(
  contentId: string,
  kind: K,
): Extract<Handoff, { kind: K }> | null {
  const left = waiting.get(contentId);
  if (left?.handoff.kind !== kind) return null;
  waiting.delete(contentId);
  if (Date.now() - left.at > MAX_AGE_MS) return null;
  return left.handoff as Extract<Handoff, { kind: K }>;
}
