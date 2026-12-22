// Server actions return their own errors. What throws in the browser is the
// request itself: no connection, a server that is restarting, a deploy that
// replaced the action. This says which one it was, in the user's words.

export type RequestFailure = "unreachable" | "new-version" | "unknown";

/** What fetch throws when a request gets no answer, per browser engine. */
const NO_ANSWER = /failed to fetch|networkerror when attempting|load failed/i;
/** What Next.js throws when something other than the app answered, such as a proxy during a restart. */
const WRONG_ANSWER = /unexpected response was received from the server/i;

export function classifyRequestFailure(error: unknown, isUnknownAction: (error: unknown) => boolean): RequestFailure {
  if (isUnknownAction(error)) return "new-version";
  const message = error instanceof Error ? error.message : "";
  return NO_ANSWER.test(message) || WRONG_ANSWER.test(message) ? "unreachable" : "unknown";
}

/** None of these claim that nothing happened: only the answer may have been lost. */
export const REQUEST_FAILURE_MESSAGES: Record<RequestFailure, string> = {
  unreachable:
    "Couldn't reach the server. Check your connection, and check if it went through before you try again.",
  "new-version": "A new version of the admin is out. Reload the page, then try again.",
  unknown: "Something went wrong, and it may or may not have gone through. Check before you try again.",
};
