import { reportError } from "@repo/sentry";
import { actionArea, actionErrorCode } from "@/lib/tracking/action-failure";
import { track } from "@/lib/tracking/track";

// What a server action or route handler tells the browser when something
// fails. Supabase, Helix and Zod error text stays on the server: it goes to
// Sentry, and the caller gets a short sentence we wrote.

/** An error whose message is written for the user and safe to show as is. */
export class ActionError extends Error {
  override name = "ActionError";
}

/**
 * Counts an error a server action answers with (`action_failed`): the part of
 * the product, from the tag, and the kind of error. On its own only for an
 * error that isn't worth a report.
 */
export function countActionError(error: unknown, tag: string): void {
  const error_code = error instanceof ActionError ? "refused" : actionErrorCode(error);
  // Not awaited: the answer doesn't wait for it, and track never throws.
  void track("action_failed", { area: actionArea(tag), error_code });
}

/** Reports and counts an error a server action answers with, when the action has its own way to say so. */
export function reportActionError(error: unknown, tag: string, context?: Record<string, unknown>): void {
  countActionError(error, tag);
  reportError(error, tag, context);
}

/**
 * The message to return for a caught error. An `ActionError` keeps its own
 * message; anything else is reported under `tag` and replaced by `fallback`.
 * Both are counted.
 */
export function toActionError(
  error: unknown,
  tag: string,
  fallback: string,
  context?: Record<string, unknown>,
): string {
  countActionError(error, tag);
  if (error instanceof ActionError) return error.message;
  reportError(error, tag, context);
  return fallback;
}

/**
 * The first issue's message from a failed Zod parse: the hints our schemas
 * spell out ("Name is required"), never the JSON dump of `error.message`.
 */
export function zodErrorMessage(error: { issues: ReadonlyArray<{ message: string }> }, fallback: string): string {
  return error.issues[0]?.message ?? fallback;
}
