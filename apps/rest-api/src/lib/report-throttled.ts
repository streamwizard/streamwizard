import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";

const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/**
 * reportError for work that a phone, a plugin or a node asks for again until
 * it works: the same failure of the same action is reported once an hour, with
 * the ids of the first one that had it. The code is part of the key by itself,
 * because errorFingerprint leaves numbers out and a database error often says
 * nothing else.
 */
export function reportThrottled(error: unknown, action: string, ids: Record<string, string | undefined> = {}): void {
  const { code } = (error ?? {}) as { code?: unknown };
  if (allowReport(`${action} ${String(code)} ${errorFingerprint(error)}`)) reportError(error, action, ids);
}
