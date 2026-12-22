import { readLocalDraftRaw } from "@/lib/cms/editor/local-draft";

/**
 * What localStorage held when a post was opened.
 *
 * Cached because the editor writes a copy of its own on every change: reading
 * live would mean the restore question watched its own output, and
 * `useSyncExternalStore` needs a snapshot that stops changing.
 */
const openingDraft = new Map<string, string | null>();

export function openingDraftSnapshot(contentId: string): string | null {
  if (!openingDraft.has(contentId)) {
    openingDraft.set(contentId, readLocalDraftRaw(contentId));
  }
  return openingDraft.get(contentId) ?? null;
}

/** After a save lands, or the copy is turned down, there is nothing left to offer. */
export function forgetOpeningDraft(contentId: string) {
  openingDraft.set(contentId, null);
}

/** The editor closed. The next visit has to read what this one left behind, not what it found. */
export function closeOpeningDraft(contentId: string) {
  openingDraft.delete(contentId);
}
