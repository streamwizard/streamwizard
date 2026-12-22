import {
  challengeReadmeRawUrl,
  challengeRepoFolder,
  parseChallengeReadme,
  type ChallengeLoader,
  type ChallengeReadme,
} from "@repo/cms";

// Fetches a challenge's README from main on GitHub and reads its commands and
// settings. Only ever the one raw URL @repo/cms builds from the loader and the
// release slug, so an admin can't point the server at anything else.

/** A README is a few KB; anything this big is not one. */
export const MAX_README_BYTES = 200 * 1024;
const TIMEOUT_MS = 10_000;

export type ReadmeFetch = { ok: true; readme: ChallengeReadme } | { ok: false; error: string };

/** The body as text, or null once it passes `max` bytes (the rest isn't read). */
async function readLimited(response: Response, max: number): Promise<string | null> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > max) return null;
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function networkError(error: unknown): ReadmeFetch {
  const timedOut = error instanceof DOMException && error.name === "TimeoutError";
  return { ok: false, error: timedOut ? "GitHub took too long to answer. Try again?" : "Couldn't reach GitHub. Try again in a minute." };
}

/** The README of a challenge on main, read into commands and settings. Never throws. */
export async function fetchChallengeReadme(
  loader: ChallengeLoader,
  releaseSlug: string,
  fetcher: typeof fetch = fetch,
): Promise<ReadmeFetch> {
  let response: Response;
  try {
    response = await fetcher(challengeReadmeRawUrl(loader, releaseSlug), {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return networkError(error);
  }
  if (response.status === 404) {
    return { ok: false, error: `No README found at ${challengeRepoFolder(loader, releaseSlug)}/README.md on main.` };
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return { ok: false, error: `GitHub answered ${response.status}. Try again in a minute.` };
  }
  let markdown: string | null;
  try {
    markdown = await readLimited(response, MAX_README_BYTES);
  } catch (error) {
    return networkError(error);
  }
  if (markdown === null) return { ok: false, error: "That README is over 200 KB, too big to import." };
  return { ok: true, readme: parseChallengeReadme(markdown) };
}
