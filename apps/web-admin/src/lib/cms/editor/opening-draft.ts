import { readLocalDrafts, type LocalDraft } from "@/lib/cms/editor/local-draft";

/**
 * The copies localStorage held when a post was opened.
 *
 * Cached because the editor writes a copy of its own on every change: reading
 * live would mean the restore question watched its own output, and
 * `useSyncExternalStore` needs a snapshot that stops changing.
 */
const openingDrafts = new Map<string, readonly LocalDraft[]>();

export function openingDraftsSnapshot(contentId: string): readonly LocalDraft[] {
  const known = openingDrafts.get(contentId);
  if (known) return known;
  const found = readLocalDrafts(contentId);
  openingDrafts.set(contentId, found);
  return found;
}

/** After its text was saved, or it was turned down, a copy isn't there to offer anymore. */
export function forgetOpeningDraft(contentId: string, key: string) {
  const known = openingDrafts.get(contentId);
  if (known?.some((copy) => copy.key === key)) {
    openingDrafts.set(
      contentId,
      known.filter((copy) => copy.key !== key),
    );
  }
}

/** The editor closed. The next visit has to read what this one left behind, not what it found. */
export function closeOpeningDraft(contentId: string) {
  openingDrafts.delete(contentId);
}
