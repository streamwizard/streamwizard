import "server-only";

import { DiscordApiError, type DiscordErrorKind, sendDiscordChannelMessage } from "@repo/discord-api";
import { buildLiveAlert, liveAlertInput, sampleAlertFacts } from "@repo/discord-message/alerts";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { ActionError } from "@/lib/action-error";
import type { AlertChannel } from "./twitch-channel";

/** Everybody in the channel sees a test, so a few are enough. Per server. */
const TESTS_PER_MINUTE = 3;
const createLimit = () => createWindowLimit({ limit: TESTS_PER_MINUTE, windowMs: 60_000 });
let sentTooMany = createLimit();

/** Only for tests: the counter starts again. */
export function resetAlertTests(): void {
  sentTooMany = createLimit();
}

/** Counts one test for this server. Throws the sentence to show when it is one too many. */
export function countAlertTest(guildId: string): void {
  if (sentTooMany(guildId)) throw new ActionError(`You can send ${TESTS_PER_MINUTE} tests a minute. Wait a bit, then try again.`);
}

const NOT_SENT: Partial<Record<DiscordErrorKind, string>> = {
  unavailable: "Discord didn't answer. Look in the channel to see if the test is there before you send another one.",
  slow_down: "Discord is busy, so the test isn't sent. Try again in a minute.",
  not_allowed: "The bot can't post in that channel. Give it View Channels and Send Messages there, then try again.",
  gone: "That channel was deleted in Discord. Pick another one.",
};

/** The alert as it goes out when the stream starts, with a made-up title. Pings nobody, whatever the alert is set to. */
export async function sendAlertTest(channelId: string, channel: AlertChannel, text: string): Promise<void> {
  try {
    await sendDiscordChannelMessage(channelId, buildLiveAlert(liveAlertInput(sampleAlertFacts(channel), text), null));
  } catch (error) {
    const shown = error instanceof DiscordApiError ? NOT_SENT[error.kind] : undefined;
    throw shown ? new ActionError(shown) : error;
  }
}
