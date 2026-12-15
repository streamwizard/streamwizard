import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  botBroadcastMessageSchema,
  botPingMessageSchema,
  botNodeScopedMessageSchema,
  consumerMessageSchema,
  ingestNodeHealthMessageSchema,
  ingestNodeMessageSchema,
  ingestNodeMetricsMessageSchema,
  ingestNodeStatsMessageSchema,
  ingestSessionEndedPayloadSchema,
  ingestSessionRegistrationSchema,
  revokeRequestSchema,
} from "./ws-server";
import { IngestStatsPayloadSchema } from "./streamwizard-events";

const ID = "5e550000-0000-4000-8000-000000000001";

describe("bot frames", () => {
  test("a broadcast passes with its payload untouched; extra keys are dropped", () => {
    const payload = { anything: [1, { deep: true }] };
    const parsed = botBroadcastMessageSchema.parse({ userId: ID, type: "channel.follow", payload, source: "old-client" });
    expect(parsed).toEqual({ userId: ID, type: "channel.follow", payload });
  });

  test("a broadcast needs a bounded userId and type", () => {
    for (const bad of [
      { type: "channel.follow", payload: {} },
      { userId: "", type: "channel.follow", payload: {} },
      { userId: ID, type: "", payload: {} },
      { userId: ID, type: "t".repeat(129), payload: {} },
      { userId: "u".repeat(129), type: "channel.follow", payload: {} },
      { userId: 7, type: "channel.follow", payload: {} },
    ]) {
      expect(botBroadcastMessageSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("ping and legacy node_metrics parse; node_metrics needs a node id and numeric rates", () => {
    expect(botNodeScopedMessageSchema.parse({ kind: "ping", ts: 5 })).toEqual({ kind: "ping", ts: 5 });
    const metrics = { kind: "node_metrics", payload: { node_id: "n1", ts: 1, rx_bytes_per_sec: -3, tx_bytes_per_sec: 2, extra: 1 } };
    expect(botNodeScopedMessageSchema.parse(metrics)).toEqual({
      kind: "node_metrics",
      payload: { node_id: "n1", ts: 1, rx_bytes_per_sec: -3, tx_bytes_per_sec: 2 },
    });
    expect(botNodeScopedMessageSchema.safeParse({ kind: "node_metrics", payload: { rx_bytes_per_sec: 1, tx_bytes_per_sec: 2 } }).success).toBe(false);
    expect(botNodeScopedMessageSchema.safeParse({ kind: "node_metrics", payload: { node_id: "n1", rx_bytes_per_sec: "1", tx_bytes_per_sec: 2 } }).success).toBe(false);
    expect(botNodeScopedMessageSchema.safeParse({ kind: "ping" }).success).toBe(false);
    expect(botNodeScopedMessageSchema.safeParse({ kind: "other" }).success).toBe(false);
  });
});

describe("ingest-node frames", () => {
  test("ingest_stats keeps numeric stats and drops identity-named ones", () => {
    const parsed = ingestNodeMessageSchema.parse({
      kind: "ingest_stats",
      session_id: ID,
      protocol: "srtla",
      stats: { kbps: 4500, label: 1, node_id: 2, note: "x" },
      at: "2026-11-04T10:00:00.000Z",
      user_id: "someone-else",
    });
    expect(parsed).toEqual({ kind: "ingest_stats", session_id: ID, protocol: "srtla", stats: { kbps: 4500 }, at: "2026-11-04T10:00:00.000Z" });
  });

  test("a StreamWizard Live sample keeps latency_ms and its feed_state; an unknown state is dropped", () => {
    const frame = { kind: "ingest_stats", session_id: ID, protocol: "swl", stats: { kbps: 630, latency_ms: 2000, feed_state: 5 } };
    expect(ingestNodeMessageSchema.parse({ ...frame, feed_state: "down" })).toEqual({
      ...frame,
      stats: { kbps: 630, latency_ms: 2000 },
      feed_state: "down",
    });
    const unknown = ingestNodeMessageSchema.parse({ ...frame, feed_state: "exploded" });
    expect(unknown).toEqual({ ...frame, stats: { kbps: 630, latency_ms: 2000 } });
    expect((unknown as { feed_state?: unknown }).feed_state).toBeUndefined();
  });

  test("the consumer payload takes swl, latency_ms and the feed states", () => {
    const base = { session_id: ID, protocol: "swl", kbps: 630, latency_ms: 2000 };
    for (const state of ["live", "degraded", "down", "recovering"]) {
      expect(IngestStatsPayloadSchema.parse({ ...base, feed_state: state })).toEqual({ ...base, feed_state: state } as never);
    }
    expect(IngestStatsPayloadSchema.parse({ ...base, feed_state: "exploded" }).feed_state).toBeUndefined();
  });

  test("SWIRL-485: picture, controller and link numbers pass; a sample at once is its own kind", () => {
    const stats = { kbps: 630, fps: 29.5, frames_lost: 2, freeze_ms: 800, target_kbps: 1800, floor_kbps: 500, links: 2, links_alive: 1 };
    const frame = { kind: "ingest_stats", session_id: ID, protocol: "swl", stats, feed_state: "degraded" };
    expect(ingestNodeMessageSchema.parse(frame)).toEqual(frame);
    const now = { ...frame, kind: "ingest_stats_now" };
    expect(ingestNodeMessageSchema.parse(now)).toEqual(now);
    const payload = IngestStatsPayloadSchema.parse({ session_id: ID, protocol: "swl", ...stats });
    expect(payload).toEqual({ session_id: ID, protocol: "swl", ...stats });
  });

  test("SWIRL-485: a ws-server from before the kind (its union, d2e580e6) refuses a sample at once", () => {
    // The old contract: these four kinds only. Its parser then drops the frame as malformed_json
    // (counted, one warning per reason) and keeps the socket; nothing is broadcast or written.
    const oldUnion = z.discriminatedUnion("kind", [
      botPingMessageSchema,
      ingestNodeMetricsMessageSchema,
      ingestNodeStatsMessageSchema,
      ingestNodeHealthMessageSchema,
    ]);
    const frame = { kind: "ingest_stats_now", session_id: ID, protocol: "swl", stats: { kbps: 90 }, feed_state: "degraded" };
    expect(oldUnion.safeParse(frame).success).toBe(false);
    expect(oldUnion.safeParse({ ...frame, kind: "ingest_stats" }).success).toBe(true);
  });

  test("node_metrics drops a node id the node put in the payload", () => {
    const parsed = ingestNodeMessageSchema.parse({ kind: "node_metrics", payload: { node_id: "x", rx_bytes_per_sec: 1, tx_bytes_per_sec: 2 } });
    expect(parsed).toEqual({ kind: "node_metrics", payload: { rx_bytes_per_sec: 1, tx_bytes_per_sec: 2 } });
  });

  test("malformed frames are refused", () => {
    for (const bad of [
      { kind: "ingest_stats", session_id: "nope", protocol: "srt", stats: {} },
      { kind: "ingest_stats", session_id: ID, protocol: "webrtc", stats: {} },
      { kind: "ingest_stats", session_id: ID, protocol: "srt", stats: "x" },
      { kind: "ingest_stats", session_id: ID, protocol: "srt" },
      { kind: "node_metrics", payload: { rx_bytes_per_sec: 1e13, tx_bytes_per_sec: 0 } },
      { kind: "ping", ts: "now" },
      { kind: "hello" },
    ]) {
      expect(ingestNodeMessageSchema.safeParse(bad).success).toBe(false);
    }
  });

  const health = { kind: "node_health", at: "2026-12-11T10:00:00Z", sessions_refused_full: 5, lookup_failures: 2 };

  test("node_health parses with and without the clock keys", () => {
    expect(ingestNodeMessageSchema.parse({ ...health, clock_drift_ppm_max: 12, clock_error_ms_max: 0.4 })).toEqual({
      ...health,
      kind: "node_health",
      clock_drift_ppm_max: 12,
      clock_error_ms_max: 0.4,
    });
    expect(ingestNodeMessageSchema.parse(health)).toEqual({ ...health, kind: "node_health" });
    expect(ingestNodeMessageSchema.safeParse({ ...health, clock_drift_ppm_max: null }).success).toBe(true);
  });

  test("node_health with a bad value is refused", () => {
    for (const bad of [
      { ...health, sessions_refused_full: -1 },
      { ...health, lookup_failures: 1.5 },
      { ...health, lookup_failures: "2" },
      { ...health, lookup_failures: undefined },
      { ...health, sessions_refused_full: 2 ** 60 },
      { ...health, clock_drift_ppm_max: Infinity },
      { ...health, clock_drift_ppm_max: NaN },
      { ...health, clock_error_ms_max: 1e9 },
      { ...health, clock_error_ms_max: "0.4" },
      { ...health, at: "x".repeat(65) },
    ]) {
      expect(ingestNodeMessageSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("/internal bodies", () => {
  test("revoke takes a known scope only", () => {
    expect(revokeRequestSchema.parse({ userId: ID, scope: "all", extra: 1 })).toEqual({ userId: ID, scope: "all" });
    expect(revokeRequestSchema.safeParse({ userId: ID, scope: "everything" }).success).toBe(false);
    expect(revokeRequestSchema.safeParse({ scope: "all" }).success).toBe(false);
  });

  test("an ingest session registration needs four UUIDs; label may be null or missing", () => {
    const body = { session_id: ID, user_id: ID, node_id: ID, stream_key_id: ID };
    expect(ingestSessionRegistrationSchema.parse({ ...body, label: "Camera 1", extra: true })).toEqual({ ...body, label: "Camera 1" });
    expect(ingestSessionRegistrationSchema.parse({ ...body, label: null })).toEqual({ ...body, label: null });
    expect(ingestSessionRegistrationSchema.parse(body)).toEqual(body);
    expect(ingestSessionRegistrationSchema.safeParse({ ...body, node_id: "node-1" }).success).toBe(false);
    expect(ingestSessionRegistrationSchema.safeParse({ ...body, label: 5 }).success).toBe(false);
    expect(ingestSessionRegistrationSchema.safeParse({ ...body, label: "x".repeat(1025) }).success).toBe(false);
  });
});

describe("consumer frames", () => {
  test("the envelope parses and keeps the payload for the per-type schema", () => {
    const frame = { userId: ID, type: "streamwizard.ingest_session_ended", payload: { session_id: ID }, ts: 1 };
    expect(consumerMessageSchema.parse(frame)).toEqual(frame);
    expect(consumerMessageSchema.safeParse({ type: "x", payload: {} }).success).toBe(false);
  });

  test("session ended needs a session UUID", () => {
    expect(ingestSessionEndedPayloadSchema.parse({ session_id: ID, node_id: ID, extra: 1 })).toEqual({ session_id: ID, node_id: ID });
    expect(ingestSessionEndedPayloadSchema.safeParse({ session_id: "x" }).success).toBe(false);
    expect(ingestSessionEndedPayloadSchema.safeParse(null).success).toBe(false);
  });

  test("session ended carries a known reason; an unknown one reads as absent", () => {
    for (const reason of ["stopped", "idle", "expired", "replaced"]) {
      expect(ingestSessionEndedPayloadSchema.parse({ session_id: ID, reason }).reason).toBe(reason as never);
    }
    const unknown = ingestSessionEndedPayloadSchema.parse({ session_id: ID, reason: "exploded" });
    expect(unknown.reason).toBeUndefined();
    expect(unknown.session_id).toBe(ID);
  });
});
