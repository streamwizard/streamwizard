import { QUEUE_CHANGED } from "@repo/commands/messages";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { pushToUser } from "@repo/ws-client";
import { env } from "@/lib/env";

/** The Queue tab reads everything again for each message, so a rush is one. */
const SETTLE_MS = 1_000;

const waiting = new Set<string>();
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

/** Somebody joined or left in Discord: the streamer's open Queue tab shows it. Best effort: the tab also looks when they come back to it. */
export function queueChanged(userId: string): void {
  if (!env.WS_SERVER_URL || waiting.has(userId)) return;
  waiting.add(userId);
  setTimeout(() => {
    waiting.delete(userId);
    pushToUser(QUEUE_CHANGED, { wsServerUrl: env.WS_SERVER_URL })(userId, {}).catch((error: unknown) => {
      if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot queue: tell dashboard", { userId });
    });
  }, SETTLE_MS).unref();
}
