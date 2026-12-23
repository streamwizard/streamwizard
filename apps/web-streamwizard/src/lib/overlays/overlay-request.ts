import { unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import { reportError } from "@repo/sentry";

// Server actions return their own errors. What throws in the browser is the
// request itself: no connection, a server that is restarting, a new deploy.

/** Says that a request got no usable answer. `message` never claims that nothing happened. */
export function tellRequestFailed(error: unknown, message: string) {
  // Redirects travel as errors too. Those belong to Next.js.
  unstable_rethrow(error);
  // A lost connection is a TypeError from fetch, and nothing we can act on.
  if (!(error instanceof TypeError)) reportError(error, "overlays.request");
  toast.error(message, { duration: 10_000 });
}

/** Runs an overlay action from the list. Resolves to null, with a toast, when the request itself fails. */
export async function requestOverlay<T>(action: () => Promise<T>): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    tellRequestFailed(error, "We didn't get an answer. Check your connection, then reload to see if it went through.");
    return null;
  }
}
