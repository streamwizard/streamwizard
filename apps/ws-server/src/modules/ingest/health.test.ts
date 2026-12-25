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
let clock = Date.parse("2026-12-08T10:00:00Z");
/** A node's socket, opened later than the ones before it. A new node each time, so no test sees another one's totals. */
function nodeSocket(ingestNodeId = `node-${++nodes}`) {
  const ws = { data: { role: "ingest-node", ingestNodeId, connectedAt: ++clock }, send: () => {} } as unknown as ServerWebSocket<ConnectionData>;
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

  test("a node that dials again counts on, and a late frame of its old socket adds nothing", () => {
    const old = nodeSocket();
    const again = nodeSocket(old.ingestNodeId);
    const send = (socket: typeof old, lookup_failures: number) => socket.send({ sessions_refused_full: 0, lookup_failures });
    send(old, 400);
    send(old, 400);
    send(again, 402);
    send(old, 401);
    send(again, 402);
    send(again, 403);
    expect(points.map((p) => p.health.lookupFailures)).toEqual([0, 0, 2, 0, 0, 1]);
  });

  test("a new ingest on a new socket starts from zero, also when the old one's last frame is late", () => {
    const old = nodeSocket();
    const restarted = nodeSocket(old.ingestNodeId);
    old.send({ sessions_refused_full: 0, lookup_failures: 400 });
    restarted.send({ sessions_refused_full: 0, lookup_failures: 1 });
    old.send({ sessions_refused_full: 0, lookup_failures: 400 });
    restarted.send({ sessions_refused_full: 0, lookup_failures: 1 });
    expect(points.map((p) => p.health.lookupFailures)).toEqual([0, 1, 0, 0]);
  });

  test("a malformed one is dropped under its own reason", () => {
    nodeSocket().send({ sessions_refused_full: "many", lookup_failures: 0 });
    expect(points).toEqual([]);
    expect(drops).toEqual(["malformed_node_health"]);
  });
});
