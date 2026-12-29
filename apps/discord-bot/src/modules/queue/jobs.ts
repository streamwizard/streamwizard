import type { Client } from "discord.js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { drawOldCards } from "./card";
import { tellTurns } from "./turns";

/** How soon somebody hears that it's their turn, and a card starts to change. */
const ROUND_MS = 5_000;

// Discord or the database being away goes wrong every round.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });
function report(error: unknown, guildId?: string): void {
  if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot queue: round", { guildId });
}

let loop: WorkLoop | null = null;

/** Keeps the cards of the viewer queue up to date, and tells people it's their turn. Once the bot is connected. */
export function startQueueRounds(client: Client<true>): void {
  loop ??= startWorkLoop({
    intervalMs: ROUND_MS,
    // Next to each other: a slow card doesn't keep somebody from hearing it's their turn.
    pass: async () => void (await Promise.all([tellTurns(client, report).catch(report), drawOldCards(client, report).catch(report)])),
    onError: report,
  });
}

export async function stopQueueRounds(): Promise<void> {
  const stopped = loop?.stop();
  loop = null;
  await stopped;
}
