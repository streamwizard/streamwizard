import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import { reportError } from "@repo/sentry";
import { classifyRequestFailure } from "@repo/sentry/request-failure";
import { SIGN_IN_PROBLEMS, signInProblemOf } from "@/lib/auth/sign-in-problem";
import { REQUEST_FAILURE_MESSAGES } from "./request-failure";

/** Why a request failed, in words. Reports it when nobody knows. */
export function requestFailureMessage(error: unknown): string {
  // Redirects and "not found" travel as errors too. Those belong to Next.js.
  unstable_rethrow(error);
  const signIn = signInProblemOf(error);
  if (signIn) return SIGN_IN_PROBLEMS[signIn].message;
  const failure = classifyRequestFailure(error, unstable_isUnrecognizedActionError);
  if (failure === "unknown") reportError(error, "actions.request");
  return REQUEST_FAILURE_MESSAGES[failure];
}

/** Says in a toast why a request failed. With `id` it replaces the last toast with that id. */
export function tellRequestFailure(error: unknown, id?: string) {
  toast.error(requestFailureMessage(error), { id });
}

/**
 * Runs client code that calls server actions. When the request itself fails
 * it says so in a toast and resolves to null, instead of letting the error
 * replace the page with an error screen.
 */
export async function guardRequest<T>(job: () => Promise<T>): Promise<T | null> {
  try {
    return await job();
  } catch (error) {
    tellRequestFailure(error);
    return null;
  }
}
