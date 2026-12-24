import { reportError } from "@repo/sentry";
import { trackIngestNodeHealth, trackIngestStream, trackWsMessage, trackWsMessageDrop } from "@repo/metrics";
import { warnOnce } from "@/lib/warn-once";
import { addBotSocket, broadcastNodeBandwidth } from "@/modules/monitor/broadcast";
import { routeBotBroadcast } from "@/modules/broadcast/route-broadcast";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";
import { updateNodeBandwidth } from "./bandwidth";
import { nodeHealthIncrease } from "./health";
import { ingestSessions } from "./sessions";
import { nodeBandwidthFrom, parseIngestNodeMessage, resolveIngestStats } from "./messages";

// role=ingest-node: pings, the node's NIC throughput and health, and live session stats.
// The node id comes from the socket's token (ws.data.ingestNodeId), never from
// the message. Frames are parsed against @repo/schemas/ws-server; a bad one
// is dropped, counted, and logged once per kind.
export function handleIngestNodeMessage(ws: ServerWebSocket<ConnectionData>, rawStr: string): void {
  addBotSocket(ws);
  const nodeId = ws.data.ingestNodeId;
  if (!nodeId) {
    trackWsMessageDrop("bot", "malformed_json");
    return;
  }
  const parsed = parseIngestNodeMessage(rawStr);
  if (!parsed.ok) {
    trackWsMessageDrop("bot", parsed.reason);
    warnOnce(`ingest-node:${parsed.reason}`, `[ingest-node] dropped a frame (${parsed.reason}) source=${ws.data.source ?? "unknown"}`);
    return;
  }
  const msg = parsed.msg;

  if (msg.kind === "ping") {
    ws.send(JSON.stringify({ kind: "pong", ts: msg.ts }));
    return;
  }

  if (msg.kind === "node_metrics") {
    const payload = nodeBandwidthFrom(nodeId, msg.payload);
    trackWsMessage("bot", "node_metrics", ws.data.source);
    updateNodeBandwidth(payload);
    broadcastNodeBandwidth({ ts: Date.now(), kind: "node_bandwidth", source: ws.data.source, payload });
    return;
  }

  if (msg.kind === "node_health") {
    trackWsMessage("bot", "node_health", ws.data.source);
    ws.data.reportsNodeHealth = true;
    trackIngestNodeHealth(nodeId, nodeHealthIncrease(nodeId, ws.data.connectedAt, msg));
    return;
  }

  // ingest_stats and ingest_stats_now. Async (a session the registry doesn't
  // know is looked up once), so it can't throw into the caller's try/catch:
  // report here instead.
  void resolveIngestStats(ingestSessions, nodeId, msg)
    .then((result) => {
      if (!result.ok) {
        trackWsMessageDrop("bot", result.reason);
        return;
      }
      routeBotBroadcast({ userId: result.userId, type: `streamwizard.${msg.kind}`, payload: result.payload }, ws.data.source);
      // A node that doesn't send node_health writes its points itself. A
      // sample sent at once covers time the next one covers again: no point.
      if (msg.kind === "ingest_stats" && ws.data.reportsNodeHealth) trackIngestStream(result.userId, result.payload);
    })
    .catch((err) => reportError(err, "ws.ingest_stats", { source: ws.data.source }));
}
