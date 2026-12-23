import { fetchOk, loadWithRetry } from "@repo/ui/overlay";

/** Marks a page that couldn't load its overlay, so a check of the HTML can tell. */
export const LOAD_FAILED_ATTRIBUTE = "data-overlay-load-failed";

/**
 * Reloads the page once it can load its overlay, after waiting at least
 * `firstWaitMs`. The page is fetched before it is reloaded: a reload while the
 * server is down would put the browser's own error page on stream.
 * Returns the stop function.
 */
export function reloadWhenBack(url: string, firstWaitMs: number, reload: () => void): () => void {
  let cancelLoad: (() => void) | undefined;
  const timer = setTimeout(() => {
    cancelLoad = loadWithRetry(
      async () => {
        const page = await fetchOk(url, { cache: "no-store" });
        if ((await page.text()).includes(LOAD_FAILED_ATTRIBUTE)) throw new Error("The overlay still can't be loaded");
      },
      { label: "overlay page", onLoaded: reload }
    );
  }, firstWaitMs);

  return () => {
    clearTimeout(timer);
    cancelLoad?.();
  };
}

const CRASHES_KEY = "overlay-crashes";

/** A page that ran this long before it crashed counts as working. */
const QUIET_MS = 10 * 60_000;

/**
 * Counts this crash and returns how many came in a row. Kept in session
 * storage, because the reload after each crash wipes everything else.
 */
export function countCrash(storage: Pick<Storage, "getItem" | "setItem">): number {
  const [previous = 0, at = 0] = (storage.getItem(CRASHES_KEY) ?? "").split(":").map(Number);
  const recent = previous > 0 && Date.now() - at < QUIET_MS;
  const count = recent ? previous + 1 : 1;
  storage.setItem(CRASHES_KEY, `${count}:${Date.now()}`);
  return count;
}
