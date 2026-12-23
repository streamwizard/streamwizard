import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import { reportError } from "@repo/sentry";
import { classifyRequestFailure, type RequestFailure } from "@repo/sentry/request-failure";

/** None of these claim that nothing happened: only the answer may have been lost. */
export const REQUEST_FAILURE_MESSAGES: Record<RequestFailure, string> = {
  unreachable: "We didn't get an answer. Check your connection, and check if it went through before you try again.",
  "new-version": "StreamWizard got an update while this page was open. Copy anything you haven't saved, then reload.",
  unknown: "Something broke, and it may or may not have gone through. Check before you try again.",
};

/**
 * Why a request failed, in words. Reports it when nobody knows. `lostAnswer`
 * replaces the general advice where the call site can say something better; an
 * outdated page always asks for a reload, since trying again can't work there.
 */
function requestFailureMessage(error: unknown, lostAnswer?: string): string {
  // Redirects and "not found" travel as errors too. Those belong to Next.js.
  unstable_rethrow(error);
  const failure = classifyRequestFailure(error, unstable_isUnrecognizedActionError);
  if (failure === "unknown") reportError(error, "actions.request");
  if (failure === "new-version") return REQUEST_FAILURE_MESSAGES[failure];
  return lostAnswer ?? REQUEST_FAILURE_MESSAGES[failure];
}

/**
 * Runs client code that calls a server action, for a caller that shows the
 * failure in place: when the request itself fails, `failed` turns the message
 * into the answer the action would have given.
 */
export async function requestOrFail<T, F>(
  job: () => Promise<T>,
  failed: (message: string) => F,
  lostAnswer?: string,
): Promise<T | F> {
  try {
    return await job();
  } catch (error) {
    return failed(requestFailureMessage(error, lostAnswer));
  }
}

/**
 * Runs client code that calls server actions. When the request itself fails
 * it says so in a toast and resolves to null, instead of letting the error
 * replace the page or leave a control busy.
 */
export function guardRequest<T>(job: () => Promise<T>, lostAnswer?: string): Promise<T | null> {
  return requestOrFail(
    job,
    (message) => {
      toast.error(message, { duration: 10_000 });
      return null;
    },
    lostAnswer,
  );
}
