import { describe, expect, mock, test } from "bun:test";
import type { BotBroadcast } from "@repo/schemas/ws-server";

const reported: string[] = [];
mock.module("@repo/sentry", () => ({ reportError: (_e: unknown, where: string) => reported.push(where) }));
const drops: string[] = [];
mock.module("@repo/metrics", () => ({ trackWsMessageDrop: (_r: string, reason: string) => drops.push(reason) }));

const { createRelay, startCluster, stopCluster, publishToClusterWithRetry } = await import("./relay");
type Bus = import("./relay").Bus;
type ClusterHandlers = import("./relay").ClusterHandlers;

/** In-memory stand-in for Redis pub/sub: every subscriber, publisher included, gets each message. */
function fakeBus(): Bus & { down: boolean; resubscribe(): void } {
  const subs: ((data: string) => void)[] = [];
  const backs: (() => void)[] = [];
  return {
    down: false,
    resubscribe: () => backs.forEach((b) => b()),
    async publish(data) {
      if (this.down) throw new Error("redis down");
      for (const s of subs) s(data);
    },
    subscribe(onMessage, onResubscribed) {
      subs.push(onMessage);
      if (onResubscribed) backs.push(onResubscribed);
    },
  };
}

/** A replica: its relay plus what reached its "sockets". Mirrors routeBotBroadcast: deliver here, then publish. */
function replica(bus: Bus) {
  const got = { broadcast: [] as string[], revoke: [] as string[], node: [] as string[], ended: [] as string[], resyncs: 0 };
  const handlers: ClusterHandlers = {
    broadcast: (msg) => got.broadcast.push(msg.type),
    revoke: async (userId, scope) => got.revoke.push(`${userId}:${scope}`),
    revokeNode: (nodeId) => got.node.push(nodeId),
    endIngestSession: (id) => got.ended.push(id),
    resync: () => got.resyncs++,
  };
  const relay = createRelay(bus, handlers);
  return {
    got,
    broadcast(msg: BotBroadcast) {
      handlers.broadcast(msg);
      relay.publish({ kind: "broadcast", msg });
    },
    async revoke(userId: string): Promise<boolean> {
      const published = relay.publish({ kind: "revoke", userId, scope: "all" });
      await handlers.revoke(userId, "all");
      return published;
    },
    publish: relay.publish,
    revokeNode(nodeId: string) {
      relay.publish({ kind: "revoke-node", nodeId });
      handlers.revokeNode(nodeId);
    },
  };
}

const NODE = "5e550000-0000-4000-8000-000000000001";
const MSG: BotBroadcast = { userId: "u1", type: "channel.follow", payload: { n: 1 } };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("cluster relay", () => {
  test("a broadcast on replica A reaches B exactly once and A exactly once", async () => {
    const bus = fakeBus();
    const a = replica(bus);
    const b = replica(bus);
    a.broadcast(MSG);
    await tick();
    expect(a.got.broadcast).toEqual(["channel.follow"]);
    expect(b.got.broadcast).toEqual(["channel.follow"]);
  });

  test("a revoke on B closes sockets on both replicas, once each", async () => {
    const bus = fakeBus();
    const a = replica(bus);
    const b = replica(bus);
    expect(await b.revoke("u1")).toBe(true);
    b.revokeNode(NODE);
    await tick();
    expect(a.got.revoke).toEqual(["u1:all"]);
    expect(b.got.revoke).toEqual(["u1:all"]);
    expect(a.got.node).toEqual([NODE]);
    expect(b.got.node).toEqual([NODE]);
  });

  test("a bus outage keeps local delivery and reports once", async () => {
    const bus = fakeBus();
    const a = replica(bus);
    const b = replica(bus);
    bus.down = true;
    reported.length = 0;
    a.broadcast(MSG);
    a.broadcast(MSG);
    await tick();
    expect(a.got.broadcast).toHaveLength(2);
    expect(b.got.broadcast).toHaveLength(0);
    expect(reported).toEqual(["ws-server.cluster-publish"]);
    // The revoke route answers 503 on this.
    expect(await a.revoke("u1")).toBe(false);
  });

  test("an ingest session end reaches the other replica", async () => {
    const bus = fakeBus();
    const a = replica(bus);
    const b = replica(bus);
    await a.publish({ kind: "ingest-session-end", sessionId: NODE });
    expect(b.got.ended).toEqual([NODE]);
    expect(a.got.ended).toEqual([]);
  });

  test("resubscribing after an outage runs the replica's resync", () => {
    const bus = fakeBus();
    const a = replica(bus);
    bus.resubscribe();
    expect(a.got.resyncs).toBe(1);
  });

  test("garbage on the channel is dropped and counted, not thrown", () => {
    let deliver: (d: string) => void = () => {};
    const handlers = { broadcast: mock(), revoke: mock(async () => 0), revokeNode: mock(), endIngestSession: mock(), resync: mock() };
    createRelay({ publish: async () => 0, subscribe: (fn) => (deliver = fn) }, handlers);
    drops.length = 0;
    expect(() => deliver("{not json")).not.toThrow();
    // Valid JSON, wrong shapes: no origin, bad scope, bad user id, unknown kind.
    deliver(JSON.stringify({ kind: "revoke", userId: "u1", scope: "all" }));
    deliver(JSON.stringify({ origin: "x", kind: "revoke", userId: "u1", scope: "everything" }));
    deliver(JSON.stringify({ origin: "x", kind: "broadcast", msg: { userId: "", type: "t", payload: 1 } }));
    deliver(JSON.stringify({ origin: "x", kind: "nuke" }));
    expect(drops).toEqual(Array(5).fill("malformed_cluster_event"));
    expect(handlers.broadcast).not.toHaveBeenCalled();
    expect(handlers.revoke).not.toHaveBeenCalled();
  });
});

describe("publishToClusterWithRetry", () => {
  test("rides out a short blip, then gives up", async () => {
    let failures = 2;
    const sent: string[] = [];
    const handlers = { broadcast: mock(), revoke: mock(async () => 0), revokeNode: mock(), endIngestSession: mock(), resync: mock() };
    startCluster(
      {
        publish: async (d) => {
          if (failures-- > 0) throw new Error("blip");
          sent.push(d);
        },
        subscribe: () => {},
      },
      handlers,
    );
    expect(await publishToClusterWithRetry({ kind: "revoke", userId: "u1", scope: "all" }, 5, 1)).toBe(true);
    expect(sent).toHaveLength(1);

    failures = 99;
    expect(await publishToClusterWithRetry({ kind: "revoke", userId: "u1", scope: "all" }, 3, 1)).toBe(false);
    expect(failures).toBe(96);
    stopCluster();
  });
});

// Real Valkey/Redis, only when REDIS_URL is set: two buses, two relays.
describe.skipIf(!process.env.REDIS_URL)("cluster relay over redis", () => {
  test("A's broadcast reaches B", async () => {
    const { redisBus } = await import("./redis-bus");
    const a = replica(redisBus(process.env.REDIS_URL!));
    const b = replica(redisBus(process.env.REDIS_URL!));
    await new Promise((r) => setTimeout(r, 300)); // let both subscribe
    a.broadcast(MSG);
    await new Promise((r) => setTimeout(r, 300));
    expect(a.got.broadcast).toHaveLength(1);
    expect(b.got.broadcast).toHaveLength(1);
  });
});
