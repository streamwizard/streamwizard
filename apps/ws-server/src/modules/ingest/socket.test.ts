import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { IngestStreamSample } from "@repo/metrics";
import { IngestStatsPayloadSchema } from "@repo/schemas/streamwizard-events";

mock.module("@repo/supabase", () => ({ supabase: {} }));
let points: { userId: string; sample: IngestStreamSample }[] = [];
let drops: string[] = [];
const metrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...metrics,
  trackIngestNodeHealth: () => {},
  trackIngestStream: (userId: string, sample: IngestStreamSample) => void points.push({ userId, sample }),
  trackWsMessageDrop: (_role: string, reason: string) => void drops.push(reason),
}));

const { websocketHandlers } = await import("@/modules/connections/socket");
const { consumers } = await import("@/modules/consumers/consumers");
const { rooms } = await import("@/modules/rooms/rooms");
const { ingestSessions } = await import("./sessions");

const NODE = "aaaaaaaa-0000-4000-8000-000000000883";
const OTHER_NODE = "bbbbbbbb-0000-4000-8000-000000000883";
const SESSION = "5e550000-0000-4000-8000-000000000883";
const OTHER_SESSION = "5e550000-0000-4000-8000-000000000884";
const USER = "0e0e0000-0000-4000-8000-000000000883";
const KEY = "4e440000-0000-4000-8000-000000000883";

const HEALTH = { kind: "node_health", sessions_refused_full: 0, lookup_failures: 0 };
const stats = (over: Record<string, unknown> = {}) => ({
  kind: "ingest_stats",
  session_id: SESSION,
  protocol: "swl",
  stats: { kbps: 4500, rtt_ms: 30 },
  feed_state: "live",
  ...over,
});

/** A socket of this role, and what it sends through the real handlers. */
function socket(role: string, data: Record<string, unknown> = {}) {
  const ws = { data: { role, userId: "_bot", channels: new Set(), connectedAt: 0, connId: `c-${role}`, ...data }, send: () => {} } as never;
  return async (...frames: unknown[]) => {
    for (const frame of frames) websocketHandlers.message(ws, JSON.stringify(frame));
    // The session is looked up before a sample goes on.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
}
const node = (id = NODE) => socket("ingest-node", { ingestNodeId: id, source: `ingest-node:${id}` });

type Frame = { userId: string; type: string; payload: Record<string, unknown> };
let got: Frame[] = [];
/** The auto switcher: it asks for both kinds of samples. */
const switcher = {
  data: { role: "consumer", consumerTypes: new Set(["streamwizard.ingest_stats", "streamwizard.ingest_stats_now"]) },
  send: (raw: string) => void got.push(JSON.parse(raw)),
} as never;

beforeEach(() => {
  points = [];
  drops = [];
  got = [];
  consumers.add(switcher);
  ingestSessions.register({ sessionId: SESSION, userId: USER, nodeId: NODE, streamKeyId: KEY, label: "Phone" });
});
afterEach(() => void consumers.delete(switcher));
afterAll(() => mock.restore());

describe("a sample sent at once (ingest_stats_now)", () => {
  test("reaches the switcher as its own event, with the identity from the session", async () => {
    await node()(stats({ kind: "ingest_stats_now", feed_state: "degraded" }));
    expect(got).toMatchObject([{ userId: USER, type: "streamwizard.ingest_stats_now" }]);
    expect(got[0]!.payload).toEqual({
      kbps: 4500,
      rtt_ms: 30,
      feed_state: "degraded",
      session_id: SESSION,
      protocol: "swl",
      node_id: NODE,
      stream_key_id: KEY,
      label: "Phone",
    });
  });

  test("doesn't reach a consumer that only asked for the sample of every second", async () => {
    const seen: string[] = [];
    const counter = { data: { role: "consumer", consumerTypes: new Set(["streamwizard.ingest_stats"]) }, send: (raw: string) => void seen.push(raw) } as never;
    consumers.add(counter);
    await node()(stats(), stats({ kind: "ingest_stats_now" }));
    consumers.delete(counter);
    expect(seen).toHaveLength(1);
  });
});

// Both kinds go through the same checks.
describe.each(["ingest_stats", "ingest_stats_now"])("%s", (kind) => {
  test("of another node's session is dropped", async () => {
    await node(OTHER_NODE)(stats({ kind }));
    expect([got, drops]).toEqual([[], ["foreign_session"]]);
  });

  test("of an ended session is dropped", async () => {
    ingestSessions.register({ sessionId: OTHER_SESSION, userId: USER, nodeId: NODE, streamKeyId: KEY, label: null });
    ingestSessions.end(OTHER_SESSION);
    await node()(stats({ kind, session_id: OTHER_SESSION }));
    expect([got, drops]).toEqual([[], ["ended_session"]]);
  });

  test.each([
    ["session id", { session_id: "nope" }],
    ["protocol", { protocol: "webrtc" }],
    ["stats", { stats: "x" }],
    ["feed state", { feed_state: "x".repeat(33) }],
  ])("with a bad %s is dropped", async (_what, bad) => {
    await node()(stats({ kind, ...bad }));
    expect([got, drops]).toEqual([[], ["malformed_ingest_stats"]]);
  });

  test("keeps at most 64 numbers, and none that name the sender", async () => {
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
    await node()(stats({ kind, stats: { node_id: 1, feed_state: 2, note: "x", ...many }, feed_state: undefined }));
    const { payload } = got[0]!;
    expect(Object.keys(payload).filter((key) => key.startsWith("k"))).toHaveLength(64);
    expect(payload).toMatchObject({ node_id: NODE });
    expect(payload).not.toHaveProperty("note");
    expect(payload).not.toHaveProperty("feed_state");
  });

  test.each(["bot", "subscriber", "consumer", "monitor"])("from a %s goes nowhere", async (role) => {
    await socket(role)(stats({ kind }));
    expect(got).toEqual([]);
  });
});

describe("a phone's sample of every second", () => {
  const PHONE = { kbps: 630, latency_ms: 3000, latency_start_ms: 2000, fps: 29.5, frames_lost: 2, freeze_ms: 800, target_kbps: 1800, floor_kbps: 500, links: 2, links_alive: 1 };

  test("reaches the user's own room with its delay, picture and link numbers", async () => {
    const seen: string[] = [];
    rooms.set(USER, { subscribers: new Set([{ data: { channels: new Set() }, send: (raw: string) => void seen.push(raw) }]) } as never);
    try {
      await node()(HEALTH, stats({ stats: PHONE, feed_state: "recovering" }));
    } finally {
      rooms.delete(USER);
    }
    const [event] = seen.map((raw) => JSON.parse(raw));
    expect(event.type).toBe("streamwizard.ingest_stats");
    expect(IngestStatsPayloadSchema.parse(event.payload)).toMatchObject({ ...PHONE, feed_state: "recovering", session_id: SESSION });
    expect(points[0]!.sample).toMatchObject(PHONE);
  });

  test("isn't lost when many come at once", async () => {
    await node()(HEALTH, ...Array.from({ length: 200 }, (_, i) => stats({ stats: { kbps: i } })));
    expect(got.map((frame) => frame.payload.kbps)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(points).toHaveLength(200);
  });
});

describe("InfluxDB points", () => {
  test("a node that reports its health gets one point per sample of every second", async () => {
    await node()(HEALTH, stats(), stats({ kind: "ingest_stats_now", feed_state: "down" }), stats({ stats: { kbps: 0 } }));
    expect(points.map(({ userId, sample }) => [userId, sample.session_id, sample.kbps, sample.feed_state])).toEqual([
      [USER, SESSION, 4500, "live"],
      [USER, SESSION, 0, "live"],
    ]);
  });

  test("a node that doesn't writes its own, so it gets none", async () => {
    // Another node that does changes nothing about that.
    await node(OTHER_NODE)(HEALTH);
    await node()({ kind: "node_metrics", payload: { rx_bytes_per_sec: 1, tx_bytes_per_sec: 1 } }, stats({ protocol: "srt", feed_state: undefined }));
    expect(got).toHaveLength(1);
    expect(points).toEqual([]);
  });

  test("a sample that is dropped gets none", async () => {
    await node(OTHER_NODE)(HEALTH, stats());
    expect(points).toEqual([]);
  });
});
