import { createHash } from "node:crypto";

/** Discord's longest nonce. */
const NONCE_LENGTH = 25;

/**
 * The nonce for one message, always the same for the same parts. Discord
 * compares it with everything the bot sent, in any server, so name the feature
 * as well: discordNonce("alert", post.id).
 */
export function discordNonce(feature: string, ...ids: string[]): string {
  return createHash("sha256").update(JSON.stringify([feature, ...ids])).digest("base64url").slice(0, NONCE_LENGTH);
}
