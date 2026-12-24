import { discordRequest } from "../lib/request";
import { route } from "../lib/route";
import type { DiscordMessagePayload } from "./payload";

/**
 * Sends a direct message to a Discord user via the bot's REST API — no
 * gateway connection needed, just the bot token. Throws on failure (e.g. the
 * user has DMs from server members disabled, or doesn't share a guild with
 * the bot); callers that want this to be best-effort should catch it.
 */
export async function sendDiscordDirectMessage(discordUserId: string, payload: DiscordMessagePayload): Promise<void> {
  const channel = await discordRequest<{ id: string }>("/users/@me/channels", {
    method: "POST",
    body: { recipient_id: discordUserId },
    failed: `Couldn't open a DM channel with ${discordUserId}`,
  });
  await discordRequest<{ id: string }>(route`/channels/${channel.id}/messages`, {
    method: "POST",
    body: payload,
    failed: `Couldn't send DM to ${discordUserId}`,
  });
}
