import "server-only";

import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { ActionError } from "@/lib/action-error";

// How often the buttons of one server's pages may send something to Discord:
// tests, messages, ticket panels, the message with "Connect Twitch" and invite
// links count together. Trying things out for ten minutes fits, a script that
// keeps pressing doesn't. Taking something away is always possible.
//
// Kept in this process: with more of them, each one has its own count.

const SENDS = 30;
const WINDOW_MINUTES = 10;

const createLimit = () => createWindowLimit({ limit: SENDS, windowMs: WINDOW_MINUTES * 60_000 });
let isOneTooMany = createLimit();

/** Counts one press of a button for this server, whatever it sends. False: don't send it. */
export function maySend(guildId: string): boolean {
  return !isOneTooMany(guildId);
}

/** The same for a button that can't go on without sending. Throws the sentence to show. */
export function countSend(guildId: string): void {
  if (!maySend(guildId)) throw new ActionError(`You've sent a lot to this server in a short time. Try again in ${WINDOW_MINUTES} minutes.`);
}

/** Only for tests: the counter starts again. */
export function resetSends(): void {
  isOneTooMany = createLimit();
}
