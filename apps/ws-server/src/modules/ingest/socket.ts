import { reportError } from "@repo/sentry";
import { trackHostSystemSample, trackIngestStreamSample, trackWsMessage, trackWsMessageDrop } from "@repo/metrics";
import { warnOnce } from "@/lib/warn-once";
import { addBotSocket, broadcastNodeBandwidth } from "@/modules/monitor/broadcast";
import { routeBotBroadcast } from "@/modules/broadcast/route-broadcast";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";
import { updateNodeBandwidth } from "./bandwidth";
import { ingestSessions } from "./sessions";
import { ingestStatsEventType, nodeBandwidthFrom, parseIngestNodeMessage, resolveIngestStats } from "./messages";
import { nodeHealthFields } from "./node-health";

// role=ingest-node: pings, the node's NIC throughput, its health and live
// session stats. Health and stats also go to InfluxDB (SWIRL-424).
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
    const { fields, totals } = nodeHealthFields(msg, ws.data.ingestHealthTotals);
    ws.data.ingestHealthTotals = totals;
    trackWsMessage("bot", "node_health", ws.data.source);
    trackHostSystemSample(nodeId, fields);
    return;
  }

  // ingest_stats. Async (a session the registry doesn't know is looked up
  // once), so it can't throw into the caller's try/catch: report here instead.
  void resolveIngestStats(ingestSessions, nodeId, msg)
    .then((result) => {
      if (!result.ok) {
        trackWsMessageDrop("bot", result.reason);
        return;
      }
      routeBotBroadcast({ userId: result.userId, type: ingestStatsEventType(msg), payload: result.payload }, ws.data.source);
      // A sample at once overlaps the next 1 s one: one Influx point per window.
      if (msg.kind === "ingest_stats_now") return;
      // After the broadcast: a metrics throw must never cost the user their stats.
      trackIngestStreamSample({
        sessionId: msg.session_id,
        userId: result.userId,
        protocol: msg.protocol,
        streamKeyId: result.payload.stream_key_id,
        label: result.payload.label,
        feedState: msg.feed_state,
        stats: msg.stats,
      });
    })
    .catch((err) => reportError(err, "ws.ingest_stats", { source: ws.data.source }));
}
