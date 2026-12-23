/**
 * How long one call to Supabase may take. Its own limits come first: it stops a
 * query after 8 seconds, and a request waits at most 10 seconds for a
 * connection. So this only ends a call nobody will answer anymore. Not shorter
 * than 30 seconds: supabase-js tries a session refresh again within that time,
 * and a second refresh with the same token can end the session.
 */
export const SUPABASE_TIMEOUT_MS = 30_000;

/**
 * postgrest-js repeats a read when the request failed, but not when it was
 * aborted, and it knows that by this `code`. A call that got no answer in time
 * goes back to the caller at once: the limit counts for the call as a whole,
 * and a write may have happened.
 */
class SupabaseTimeoutError extends Error {
  override name = "TimeoutError";
  readonly code = "ABORT_ERR";

  constructor() {
    super(`Supabase gave no answer within ${SUPABASE_TIMEOUT_MS / 1000} seconds`);
  }
}

/** A file can take as long as its size and the connection ask for. */
function isFileTransfer(input: RequestInfo | URL): boolean {
  return new URL(input instanceof Request ? input.url : input).pathname.startsWith("/storage/v1/");
}

/** The `fetch` of every Supabase client in this package. Realtime's WebSocket doesn't go through it. */
export const limitedFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (isFileTransfer(input)) return fetch(input, init);
  const limit = AbortSignal.timeout(SUPABASE_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
  try {
    return await fetch(input, { ...init, signal });
  } catch (error) {
    if (limit.aborted && !init?.signal?.aborted) throw new SupabaseTimeoutError();
    throw error;
  }
}) as typeof fetch;
