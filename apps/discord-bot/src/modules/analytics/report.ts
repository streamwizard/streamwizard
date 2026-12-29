import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";

// This runs for every message and every minute, so what fails keeps failing:
// the same failure is reported once an hour at most.
const allow = createReportThrottle({ intervalMs: 60 * 60_000 });

export function reportAnalyticsError(error: unknown, guildId?: string): void {
  if (allow(errorFingerprint(error))) reportError(error, "discord-bot analytics", { guildId });
}
