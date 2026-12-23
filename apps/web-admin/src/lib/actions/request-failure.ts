import type { RequestFailure } from "@repo/sentry/request-failure";

/** None of these claim that nothing happened: only the answer may have been lost. */
export const REQUEST_FAILURE_MESSAGES: Record<RequestFailure, string> = {
  unreachable:
    "Couldn't reach the server. Check your connection, and check if it went through before you try again.",
  "new-version": "A new version of the admin is out. Reload the page, then try again.",
  unknown: "Something went wrong, and it may or may not have gone through. Check before you try again.",
};
