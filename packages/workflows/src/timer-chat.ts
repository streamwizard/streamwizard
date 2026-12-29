/**
 * How many messages came by in a channel's chat, for timers that wait until
 * chat is active. The engine opens the counter while the channel is live and
 * has such a timer, and keeps it open; the bot (`@repo/workflow-intake`) only
 * adds to one that is there, so no other channel is counted. Only a number.
 */

/** The engine keeps it open every minute, so a counter nobody needs is gone soon. */
export const TIMER_CHAT_TTL_SECONDS = 5 * 60;

export const timerChatKey = (broadcasterId: string): string => `timers:chat:${broadcasterId}`;
