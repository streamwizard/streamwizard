import type { BotBroadcast } from "@repo/schemas/ws-server";
import { trackWsMessage, trackWsMessageDrop } from "@repo/metrics";
import { rooms, broadcastToRoom } from "@/modules/rooms/rooms";
import { broadcastToMonitors } from "@/modules/monitor/broadcast";
import { sanitizePayload } from "@/modules/monitor/sanitize";
import { broadcastToConsumers } from "@/modules/consumers/consumers";

/**
 * Single routing path for a parsed `{userId, type, payload}` bot broadcast,
 * shared by the bot WS message handler and POST /internal/broadcast: deliver
 * to the user's room subscribers, mirror to monitors, and fan out to trusted
 * consumers (even when no room exists — the obs-auto-switcher must see stats
 * while no dashboard is open).
 *
 * `delivered`: a subscriber that listens to this message type got it. A room
 * with only other listeners (a dashboard page, say) doesn't count. With a
 * `sceneId` only a browser source of that overlay counts.
 */
export function routeBotBroadcast(msg: BotBroadcast, source?: string): { delivered: boolean } {
  trackWsMessage("bot", msg.type, source);

  const room = rooms.get(msg.userId);
  if (!room) trackWsMessageDrop("bot", "room_not_found");
  const delivered = room ? broadcastToRoom(room, msg.type, msg.payload, msg.sceneId) : false;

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
    meta: { subscriberCount: room?.subscribers.size ?? 0, delivered },
  });

  broadcastToConsumers(msg.userId, msg.type, msg.payload);
  return { delivered };
}
