import { reportError } from "@repo/sentry";

/**
 * Runs a side step of the stream pipeline. A failure is reported under
 * `context` and the channel's owner, and reads as undefined, so the steps
 * after it still run.
 */
export async function bestEffort<T>(
  context: string,
  userId: string,
  step: () => Promise<T>,
  extra?: Record<string, unknown>,
): Promise<T | undefined> {
  try {
    return await step();
  } catch (error) {
    reportError(error, context, { ...extra, userId });
    return undefined;
  }
}
