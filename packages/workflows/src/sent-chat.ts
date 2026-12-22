/**
 * Chat sent by our own accounts (the bot, or the streamer's), as it came back
 * from Twitch. When Twitch's answer to a send got lost, the engine looks here
 * whether the message is in chat before it sends it again. The bot writes it
 * (`@repo/workflow-intake`), the engine reads it.
 */

/** As long as the engine remembers its own message ids: a retry comes well within it. */
export const SENT_CHAT_TTL_SECONDS = 5 * 60;

/** The Redis key holding the id of the newest message with this text from this account in this channel. */
export function sentChatKey(broadcasterId: string, senderId: string, text: string): string {
  // Twitch trims a message and squeezes its spaces, so both sides do.
  return `wf:chat:${broadcasterId}:${senderId}:${text.trim().replace(/\s+/g, " ")}`;
}
