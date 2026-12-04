import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";
import { minecraftBridge } from "./bridge";

// role=minecraft: socket lifecycle for one Minecraft server running the
// StreamWizard mod. The server id comes from the key the socket authenticated
// with (ws.data.minecraftServerId), never from a message.

export function openMinecraftSocket(ws: ServerWebSocket<ConnectionData>): void {
  const serverId = ws.data.minecraftServerId;
  if (!serverId) {
    ws.close(1008, "Unauthorized");
    return;
  }
  minecraftBridge.connect(serverId, ws);
}

export function handleMinecraftMessage(ws: ServerWebSocket<ConnectionData>, raw: string): void {
  const serverId = ws.data.minecraftServerId;
  if (serverId) minecraftBridge.handleMessage(serverId, ws, raw);
}

export function closeMinecraftSocket(ws: ServerWebSocket<ConnectionData>): void {
  const serverId = ws.data.minecraftServerId;
  if (serverId) minecraftBridge.disconnect(serverId, ws);
}
