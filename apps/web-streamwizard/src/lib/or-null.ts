import { reportError } from "@repo/sentry";

/**
 * For a part the page can do without: when its read fails, that is reported
 * and the answer is null, so the rest still shows. Say that the part didn't
 * load, or leave it out, but never show it as zero or "none yet". A read the
 * page is about throws instead, and the error screen takes over.
 */
export async function orNull<T>(read: Promise<T>, tag: string, context?: Record<string, unknown>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    reportError(error, tag, context);
    return null;
  }
}
