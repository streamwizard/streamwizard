/**
 * True when Supabase Auth couldn't answer, as opposed to answering "no": it was
 * unreachable, rate limited, or failed itself. A gate still refuses then, but
 * the user isn't signed out and shouldn't be told so.
 */
export function isAuthOutage(error: { name?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  // Retryable: no response, or a gateway error. Unknown: a body that isn't
  // Supabase's JSON, such as a proxy's error page.
  if (error.name === "AuthRetryableFetchError" || error.name === "AuthUnknownError") return true;
  return error.status === 429 || (error.status ?? 0) >= 500;
}
