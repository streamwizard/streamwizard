import { overlayGets } from "@repo/schemas/widgets/overlay-events";
import type { ServerWebSocket } from "bun";
import { MAX_SOCKETS_PER_OVERLAY, MAX_SOCKETS_PER_USER } from "@/lib/limits";
import type { ConnectionData } from "@/types/connections";

export interface RoomData {
  subscribers: Set<ServerWebSocket<ConnectionData>>;
}

export const rooms = new Map<string, RoomData>();

/** Whether a user, or one overlay link of theirs, already has as many open sockets as it may. */
export function isRoomFull(userId: string, sceneId?: string): boolean {
  const sockets = rooms.get(userId)?.subscribers;
  if (!sockets) return false;
  if (sockets.size >= MAX_SOCKETS_PER_USER) return true;
  if (!sceneId) return false;
  let ofOverlay = 0;
  for (const socket of sockets) if (socket.data.credential?.sceneId === sceneId) ofOverlay++;
  return ofOverlay >= MAX_SOCKETS_PER_OVERLAY;
}

/** Whether a subscriber asked for this type and, for an overlay link, whether a widget there uses it. */
export function shouldReceive(ws: ServerWebSocket<ConnectionData>, eventType: string): boolean {
  const { channels, overlay } = ws.data;
  if (overlay && !overlayGets(overlay.events, eventType)) return false;
  return channels.size === 0 || channels.has(eventType);
}

/**
 * Sends to every subscriber that listens to this type. Returns whether at
 * least one got it; with `sceneId`, whether a browser source of that overlay did.
 */
export function broadcastToRoom(room: RoomData, type: string, payload: unknown, sceneId?: string): boolean {
  const msg = JSON.stringify({ type, payload });
  let delivered = false;
  for (const sub of room.subscribers) {
    // send() answers 0 for a frame dropped on a closing connection.
    if (!shouldReceive(sub, type) || sub.send(msg) === 0) continue;
    if (!sceneId || sub.data.credential?.sceneId === sceneId) delivered = true;
  }
  return delivered;
}
