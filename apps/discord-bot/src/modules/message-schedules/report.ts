import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";

// The loop runs a few times a minute, so what fails keeps failing: the same
// failure is reported once an hour at most.
const allow = createReportThrottle({ intervalMs: 60 * 60_000 });

export function reportTimedMessageError(error: unknown, guildId?: string): void {
  if (allow(errorFingerprint(error))) reportError(error, "discord-bot message-schedules", { guildId });
}
