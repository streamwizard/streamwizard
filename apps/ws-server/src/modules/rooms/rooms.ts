import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

export interface RoomData {
  subscribers: Set<ServerWebSocket<ConnectionData>>;
}

export const rooms = new Map<string, RoomData>();

export function shouldReceive(ws: ServerWebSocket<ConnectionData>, eventType: string): boolean {
  const ch = ws.data.channels;
  return ch.size === 0 || ch.has(eventType);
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
