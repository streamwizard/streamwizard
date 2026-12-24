import { getBotSockets } from "@/modules/monitor/broadcast";

/**
 * Sends one text frame to every open socket of an ingest node and returns how
 * many took it. A node that is dialling again can have two for a moment.
 *
 * Sockets are per process: with more than one ws-server, one that doesn't hold
 * the node's socket returns 0.
 */
export function sendToIngestNode(nodeId: string, frame: string): number {
  let sent = 0;
  for (const ws of getBotSockets().values()) {
    // Bun's send() gives 0 for a dropped frame and -1 for one that waits its turn.
    if (ws.data.ingestNodeId === nodeId && ws.send(frame) !== 0) sent++;
  }
  return sent;
}
