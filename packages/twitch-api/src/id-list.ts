/** The most ids Helix takes in one call. */
const MAX_IDS = 100;

/**
 * Throws above Helix's own cap instead of cutting the list, because a partial
 * answer reads as "the others aren't". Callers with more ids go in chunks.
 */
export function assertIdCount(caller: string, ids: readonly string[]): void {
  if (ids.length > MAX_IDS) throw new Error(`${caller} accepts at most ${MAX_IDS} ids, got ${ids.length}`);
}

/** The list in an answer. Throws when there is none, because an empty list reads as "none of them". */
export function listIn<Row>(caller: string, answer: { data: Row[] }): Row[] {
  const rows: unknown = answer?.data;
  if (!Array.isArray(rows)) throw new Error(`${caller}: Twitch gave no list`);
  return rows;
}

/** Helix wants `id=a&id=b`; axios would otherwise emit `id[]=a&id[]=b`. */
export const repeatedParams = { indexes: null } as const;
