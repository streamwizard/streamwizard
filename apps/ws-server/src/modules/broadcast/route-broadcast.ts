import type { BotBroadcast } from "@repo/schemas/ws-server";
import { trackWsMessage, trackWsMessageDrop } from "@repo/metrics";
import { rooms, broadcastToRoom } from "@/modules/rooms/rooms";
import { broadcastToMonitors } from "@/modules/monitor/broadcast";
import { sanitizePayload } from "@/modules/monitor/sanitize";
import { broadcastToConsumers } from "@/modules/consumers/consumers";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { minecraftRedemptions, minecraftRiftChat, minecraftVillagers } from "@/modules/minecraft/channel-points";
import { REDEMPTION_ADD } from "@/modules/minecraft/redemptions";
import { CHAT_CLEAR, CHAT_CLEAR_USER, CHAT_MESSAGE, CHAT_MESSAGE_DELETE } from "@/modules/minecraft/villagers/filter";

const VILLAGER_CHAT_TYPES: ReadonlySet<string> = new Set([CHAT_MESSAGE, CHAT_MESSAGE_DELETE, CHAT_CLEAR_USER, CHAT_CLEAR]);

/**
 * Single routing path for a parsed `{userId, type, payload}` bot broadcast,
 * shared by the bot WS message handler and POST /internal/broadcast: mirror to
 * monitors, fan out to trusted consumers (even when no room exists — the
 * obs-auto-switcher must see stats while no dashboard is open), then deliver
 * to the user's room subscribers.
 */
export function routeBotBroadcast(msg: BotBroadcast, source?: string): { delivered: boolean } {
  trackWsMessage("bot", msg.type, source);

  const room = rooms.get(msg.userId);
  // Mirror to monitors even when nobody subscribes — ops needs to see
  // stream stats for users whose dashboard isn't open. `delivered` tells
  // the two cases apart.
  broadcastToMonitors({
    ts: Date.now(),
    kind: "message",
    direction: "inbound",
    role: "bot",
    roomId: msg.userId,
    eventType: msg.type,
    payload: sanitizePayload(msg.payload),
    source,
    meta: { subscriberCount: room?.subscribers.size ?? 0, delivered: !!room },
  });

  broadcastToConsumers(msg.userId, msg.type, msg.payload);

  // A channel-point redeem may be one of the streamer's Minecraft rewards.
  if (msg.type === REDEMPTION_ADD && env.MINECRAFT_SERVER_KEYS) {
    void minecraftRedemptions.handle(msg.userId, msg.payload).catch((err) => reportError(err, "minecraft.redemption", { userId: msg.userId }));
  }

  // Chat lines of a streamer standing in a Minecraft village may be said by its villagers.
  if (VILLAGER_CHAT_TYPES.has(msg.type) && env.MINECRAFT_SERVER_KEYS && env.VILLAGER_CHAT_ENABLED) {
    try {
      minecraftVillagers.chat(msg.userId, msg.type, msg.payload);
    } catch (err) {
      reportError(err, "minecraft.villager_chat", { userId: msg.userId });
    }
  }

  // ... and float in the sky of their rift while they are in it.
  if (VILLAGER_CHAT_TYPES.has(msg.type) && env.MINECRAFT_SERVER_KEYS && env.RIFT_CHAT_ENABLED) {
    try {
      minecraftRiftChat.chat(msg.userId, msg.type, msg.payload);
    } catch (err) {
      reportError(err, "minecraft.rift_chat", { userId: msg.userId });
    }
  }

  if (!room) {
    trackWsMessageDrop("bot", "room_not_found");
    return { delivered: false };
  }
  broadcastToRoom(room, msg.type, msg.payload);
  return { delivered: true };
}
