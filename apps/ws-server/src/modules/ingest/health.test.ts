import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import type { IngestNodeHealthPoint } from "@repo/metrics";
import type { ConnectionData } from "@/types/connections";

mock.module("@repo/supabase", () => ({ supabase: {} }));
let points: { nodeId: string; health: IngestNodeHealthPoint }[] = [];
let drops: string[] = [];
const metrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...metrics,
  trackIngestNodeHealth: (nodeId: string, health: IngestNodeHealthPoint) => void points.push({ nodeId, health }),
  trackWsMessageDrop: (_role: string, reason: string) => void drops.push(reason),
}));

const { handleIngestNodeMessage } = await import("./socket");

let nodes = 0;
/** A node's socket. A new node each time, so no test sees another one's totals. */
function nodeSocket() {
  const ingestNodeId = `node-${++nodes}`;
  const ws = { data: { role: "ingest-node", ingestNodeId }, send: () => {} } as unknown as ServerWebSocket<ConnectionData>;
  const send = (frame: Record<string, unknown>) =>
    handleIngestNodeMessage(ws, JSON.stringify({ kind: "node_health", at: "2026-12-08T10:00:00Z", ...frame }));
  return { ingestNodeId, send };
}

beforeEach(() => {
  points = [];
  drops = [];
});

describe("node_health", () => {
  test("becomes a point for the node of the socket's token", () => {
    const { ingestNodeId, send } = nodeSocket();
    send({ node_id: "another", clock_drift_ppm_max: 12, clock_error_ms_max: 0.4, sessions_refused_full: 5, lookup_failures: 2 });
    expect(points).toEqual([
      { nodeId: ingestNodeId, health: { clockDriftPpmMax: 12, clockErrorMsMax: 0.4, sessionsRefusedFull: 0, lookupFailures: 0 } },
    ]);
    expect(drops).toEqual([]);
  });

  test("counts what was added since the previous frame, also after the ingest restarted", () => {
    const { send } = nodeSocket();
    const totals = [[5, 2], [7, 2], [7, 3], [1, 0]];
    for (const [sessions_refused_full, lookup_failures] of totals) send({ sessions_refused_full, lookup_failures });
    expect(points.map((p) => [p.health.sessionsRefusedFull, p.health.lookupFailures])).toEqual([[0, 0], [2, 0], [0, 1], [1, 0]]);
  });

  test("a malformed one is dropped under its own reason", () => {
    nodeSocket().send({ sessions_refused_full: "many", lookup_failures: 0 });
    expect(points).toEqual([]);
    expect(drops).toEqual(["malformed_node_health"]);
  });
});
