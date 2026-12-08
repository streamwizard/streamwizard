import type { BotBroadcast } from "@repo/schemas/ws-server";
import { trackWsMessage, trackWsMessageDrop } from "@repo/metrics";
import { rooms, broadcastToRoom } from "@/modules/rooms/rooms";
import { broadcastToMonitors } from "@/modules/monitor/broadcast";
import { sanitizePayload } from "@/modules/monitor/sanitize";
import { broadcastToConsumers } from "@/modules/consumers/consumers";
import { publishToCluster } from "@/modules/cluster/relay";

/**
 * Single routing path for a parsed `{userId, type, payload}` bot broadcast,
 * shared by the bot WS message handler and POST /internal/broadcast: mirror to
 * monitors, fan out to trusted consumers (even when no room exists — the
 * obs-auto-switcher must see stats while no dashboard is open), then deliver
 * to the user's room subscribers. Delivers here, then hands it to the other
 * replicas (modules/cluster). `delivered` is about this replica's room only.
 */
export function routeBotBroadcast(msg: BotBroadcast, source?: string): { delivered: boolean } {
  trackWsMessage("bot", msg.type, source);
  const delivered = deliverBotBroadcast(msg, source);
  // shortcut: the drop metric counts "no room on the receiving replica", even when another replica has one; fine while replicas share load evenly.
  if (!delivered) trackWsMessageDrop("bot", "room_not_found");
  void publishToCluster({ kind: "broadcast", msg, source });
  return { delivered };
}

/** Delivers to this replica's monitors, consumers and room. Also the cluster handler. */
export function deliverBotBroadcast(msg: BotBroadcast, source?: string): boolean {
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

  if (!room) return false;
  broadcastToRoom(room, msg.type, msg.payload);
  return true;
}
