/**
 * Makes a function that runs work under a key, and answers null when work under
 * that key is still going on. For what may never run twice at once, like two
 * posts of one message that would both look for the old one. In memory, so it
 * only counts within one process.
 */
export function createOneAtATime(): <T>(key: string, work: () => Promise<T>) => Promise<T | null> {
  const busy = new Set<string>();
  return async (key, work) => {
    if (busy.has(key)) return null;
    busy.add(key);
    try {
      return await work();
    } finally {
      busy.delete(key);
    }
  };
}
