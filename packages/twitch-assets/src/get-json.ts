const TIMEOUT_MS = 5000;

/**
 * GET (or POST, through `init`) from the emote providers' public APIs.
 *
 * Undefined on a 404 and on a failure, so callers can treat both as "nothing
 * to show". Only the failure (timeout, any other error status, a body that
 * isn't JSON) also calls `onFailure`: a 404 is a real answer that may be
 * cached, "this channel has no account here", and a failure is not.
 */
export async function getJson(url: string, onFailure?: () => void, init?: RequestInit): Promise<unknown | undefined> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json", ...(init?.headers ?? {}) },
    });
    if (response.ok) return await response.json();
    if (response.status !== 404) onFailure?.();
  } catch {
    onFailure?.();
  }
  return undefined;
}
