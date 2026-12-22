import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import { reportError } from "@repo/sentry";
import { SIGN_IN_PROBLEMS, signInProblemOf } from "@/lib/auth/sign-in-problem";
import { classifyRequestFailure, REQUEST_FAILURE_MESSAGES } from "./request-failure";

/**
 * Runs client code that calls server actions. When the request itself fails
 * it says so in a toast and resolves to null, instead of letting the error
 * replace the page with an error screen.
 */
export async function guardRequest<T>(job: () => Promise<T>): Promise<T | null> {
  try {
    return await job();
  } catch (error) {
    // Redirects and "not found" travel as errors too. Those belong to Next.js.
    unstable_rethrow(error);
    const signIn = signInProblemOf(error);
    if (signIn) {
      toast.error(SIGN_IN_PROBLEMS[signIn].message);
      return null;
    }
    const failure = classifyRequestFailure(error, unstable_isUnrecognizedActionError);
    if (failure === "unknown") reportError(error, "actions.request");
    toast.error(REQUEST_FAILURE_MESSAGES[failure]);
    return null;
  }
}
