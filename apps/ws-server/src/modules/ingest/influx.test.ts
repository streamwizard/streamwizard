import { beforeEach, describe, expect, mock, test } from "bun:test";

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";
process.env.TOKEN_ENCRYPTION_KEY ??= "test-key";

// SWIRL-424: the Influx points ws-server writes from an ingest node's frames.
mock.module("@repo/supabase", () => ({ supabase: {} }));
const streamWrites: unknown[] = [];
const hostWrites: [string, Record<string, number>][] = [];
// Keep every other export real: bun's module mocks are process-wide.
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...realMetrics,
  trackIngestStreamSample: (s: unknown) => streamWrites.push(s),
  trackHostSystemSample: (node: string, fields: Record<string, number>) => hostWrites.push([node, fields]),
}));

const { handleIngestNodeMessage } = await import("./socket");
const { ingestSessions } = await import("./sessions");
const { nodeHealthFields } = await import("./node-health");

const NODE_A = "aaaaaaaa-0000-4000-8000-000000000424";
const NODE_B = "bbbbbbbb-0000-4000-8000-000000000424";
const SESSION = "5e550000-0000-4000-8000-000000000424";
const FOREIGN = "5e550000-0000-4000-8000-000000000425";
const USER = "0e0e0000-0000-4000-8000-000000000424";
const KEY = "4e440000-0000-4000-8000-000000000424";

ingestSessions.register({ sessionId: SESSION, userId: USER, nodeId: NODE_A, streamKeyId: KEY, label: "Cam 1" });
ingestSessions.register({ sessionId: FOREIGN, userId: USER, nodeId: NODE_B, streamKeyId: KEY, label: null });

function socket(nodeId: string) {
  return { data: { role: "ingest-node", ingestNodeId: nodeId, source: `ingest-node:${nodeId}`, connId: nodeId }, send: () => 0 } as never;
}
const send = (ws: never, frame: Record<string, unknown>) => handleIngestNodeMessage(ws, JSON.stringify(frame));
const settle = () => new Promise((r) => setTimeout(r, 0));
const health = (refused: number, lookups: number, extra: Record<string, unknown> = {}) => ({
  kind: "node_health",
  at: "2026-12-11T10:00:00Z",
  sessions_refused_full: refused,
  lookup_failures: lookups,
  ...extra,
});

beforeEach(() => {
  streamWrites.length = 0;
  hostWrites.length = 0;
});

describe("node_health increases", () => {
  test("first frame: no increase; then the difference; a lower total is a restart", () => {
    let r = nodeHealthFields(health(5, 2) as never, undefined);
    expect(r.fields).toEqual({ ws_broadcast_connected: 1 });
    r = nodeHealthFields(health(8, 2) as never, r.totals);
    expect(r.fields).toEqual({ ws_broadcast_connected: 1, ingest_sessions_refused_full: 3, ingest_lookup_failures: 0 });
    r = nodeHealthFields(health(1, 4) as never, r.totals);
    expect(r.fields).toEqual({ ws_broadcast_connected: 1, ingest_sessions_refused_full: 1, ingest_lookup_failures: 2 });
  });
});

describe("host_system from node_health", () => {
  test("node id from the token, clock fields when present, increases per socket", () => {
    const ws = socket(NODE_A);
    send(ws, health(5, 2, { clock_drift_ppm_max: 12, clock_error_ms_max: 0.4, node_id: NODE_B }));
    send(ws, health(7, 2));
    expect(hostWrites).toEqual([
      [NODE_A, { ws_broadcast_connected: 1, ingest_clock_drift_ppm_max: 12, ingest_clock_error_ms_max: 0.4 }],
      [NODE_A, { ws_broadcast_connected: 1, ingest_sessions_refused_full: 2, ingest_lookup_failures: 0 }],
    ]);
    // A new socket (reconnect) starts over: no increase on its first frame.
    send(socket(NODE_A), health(9, 3));
    expect(hostWrites[2]).toEqual([NODE_A, { ws_broadcast_connected: 1 }]);
  });

  test("a bad frame writes nothing", () => {
    send(socket(NODE_A), health(-1, 2));
    send(socket(NODE_A), health(1, 2, { clock_error_ms_max: "x" }));
    expect(hostWrites).toEqual([]);
  });
});

describe("ingest_stream from ingest_stats", () => {
  const stats = (session_id: string) => ({
    kind: "ingest_stats",
    session_id,
    protocol: "swl",
    stats: { kbps: 4200, rtt_ms: 30 },
    feed_state: "live",
  });

  test("an own session's sample is written with the registry's user and key", async () => {
    send(socket(NODE_A), stats(SESSION));
    await settle();
    expect(streamWrites).toEqual([
      {
        sessionId: SESSION,
        userId: USER,
        protocol: "swl",
        streamKeyId: KEY,
        label: "Cam 1",
        feedState: "live",
        stats: { kbps: 4200, rtt_ms: 30 },
      },
    ]);
  });

  test("another node's session writes nothing", async () => {
    send(socket(NODE_A), stats(FOREIGN));
    await settle();
    expect(streamWrites).toEqual([]);
  });

  test("an ended session writes nothing", async () => {
    const ended = "5e550000-0000-4000-8000-000000000426";
    ingestSessions.register({ sessionId: ended, userId: USER, nodeId: NODE_A, streamKeyId: KEY, label: null });
    ingestSessions.end(ended);
    send(socket(NODE_A), stats(ended));
    await settle();
    expect(streamWrites).toEqual([]);
  });
});
