import { reportError } from "@repo/sentry";
import { gotNoAnswer } from "@repo/sentry/no-answer";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";

/**
 * A server action's answer, or `unanswered` when the request itself fails (no
 * connection, a deploy). Without it that error replaces the page with the
 * error screen, and everything typed on the page is gone.
 */
export async function answerOr<T>(request: Promise<T>, unanswered: NoInfer<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    // Redirects and "not found" travel as errors too. Those belong to Next.js.
    unstable_rethrow(error);
    if (!gotNoAnswer(error) && !unstable_isUnrecognizedActionError(error)) reportError(error, "actions.request");
    return unanswered;
  }
}
