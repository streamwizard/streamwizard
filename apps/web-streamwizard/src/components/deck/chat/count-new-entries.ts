/**
 * How many entries came in after the one last shown. The room keeps a limited
 * number, so once it is full the length stays the same while the rows move on.
 */
export function countNewEntries(entries: readonly { id: string }[], lastShownId: string | undefined): number {
  // Not found gives -1: the last shown entry fell off, so every row is newer.
  return entries.length - 1 - entries.findLastIndex((entry) => entry.id === lastShownId);
}
