export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` until it succeeds, waiting out one entry of `delaysMs` after
 * each failure. Throws the last error when every attempt failed. For work that
 * is safe to repeat and that no request is waiting on.
 */
export async function retry<T>(work: () => Promise<T>, delaysMs: readonly number[]): Promise<T> {
  for (const delay of delaysMs) {
    try {
      return await work();
    } catch {
      await sleep(delay);
    }
  }
  return work();
}
