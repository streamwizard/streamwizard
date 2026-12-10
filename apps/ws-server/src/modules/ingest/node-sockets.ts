import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

// Open role=ingest-node sockets by node id, so a control frame (reset_latency)
// can reach the node that runs a session. Registered in the socket lifecycle
// (connections/socket.ts). A node may briefly hold two sockets while it
// reconnects, so each id maps to a set.
//
// shortcut: the map is per process; with more than one ws-server replica a
// reset may land on one without the node's socket (the route then answers
// 503). Upgrade to a pub/sub fan-out when we run replicas.

type IngestSocket = ServerWebSocket<ConnectionData>;

const byNode = new Map<string, Set<IngestSocket>>();

export function addIngestNodeSocket(ws: IngestSocket): void {
  const nodeId = ws.data.ingestNodeId;
  if (!nodeId) return;
  const set = byNode.get(nodeId);
  if (set) set.add(ws);
  else byNode.set(nodeId, new Set([ws]));
}

export function removeIngestNodeSocket(ws: IngestSocket): void {
  const nodeId = ws.data.ingestNodeId;
  if (!nodeId) return;
  const set = byNode.get(nodeId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) byNode.delete(nodeId);
}

/** Sends a text frame to every open socket of a node. Returns how many got it. */
export function sendToIngestNode(nodeId: string, frame: string): number {
  let sent = 0;
  for (const ws of byNode.get(nodeId) ?? []) {
    // Bun's send: bytes sent, -1 when queued under backpressure, 0 when dropped.
    if (ws.send(frame) !== 0) sent++;
  }
  return sent;
}
