import { describe, expect, mock, test } from "bun:test";
import type { BotBroadcast } from "@repo/schemas/ws-server";

const reported: string[] = [];
mock.module("@repo/sentry", () => ({ reportError: (_e: unknown, where: string) => reported.push(where) }));

const { createRelay } = await import("./relay");
type Bus = import("./relay").Bus;
type ClusterHandlers = import("./relay").ClusterHandlers;

/** In-memory stand-in for Redis pub/sub: every subscriber, publisher included, gets each message. */
function fakeBus(): Bus & { down: boolean } {
  const subs: ((data: string) => void)[] = [];
  return {
    down: false,
    async publish(data) {
      if (this.down) throw new Error("redis down");
      for (const s of subs) s(data);
    },
    subscribe(onMessage) {
      subs.push(onMessage);
    },
  };
}

/** A replica: its relay plus what reached its "sockets". Mirrors routeBotBroadcast: deliver here, then publish. */
function replica(bus: Bus) {
  const got = { broadcast: [] as string[], revoke: [] as string[], node: [] as string[] };
  const handlers: ClusterHandlers = {
    broadcast: (msg) => got.broadcast.push(msg.type),
    revoke: async (userId, scope) => got.revoke.push(`${userId}:${scope}`),
    revokeNode: (nodeId) => got.node.push(nodeId),
  };
  const relay = createRelay(bus, handlers);
  return {
    got,
    broadcast(msg: BotBroadcast) {
      handlers.broadcast(msg);
      relay.publish({ kind: "broadcast", msg });
    },
    async revoke(userId: string) {
      relay.publish({ kind: "revoke", userId, scope: "all" });
      await handlers.revoke(userId, "all");
    },
    revokeNode(nodeId: string) {
      relay.publish({ kind: "revoke-node", nodeId });
      handlers.revokeNode(nodeId);
    },
  };
}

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
    await b.revoke("u1");
    b.revokeNode("node-1");
    await tick();
    expect(a.got.revoke).toEqual(["u1:all"]);
    expect(b.got.revoke).toEqual(["u1:all"]);
    expect(a.got.node).toEqual(["node-1"]);
    expect(b.got.node).toEqual(["node-1"]);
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
  });

  test("garbage on the channel is reported, not thrown", () => {
    let deliver: (d: string) => void = () => {};
    const handlers = { broadcast: mock(), revoke: mock(async () => 0), revokeNode: mock() };
    createRelay({ publish: async () => 0, subscribe: (fn) => (deliver = fn) }, handlers);
    reported.length = 0;
    expect(() => deliver("{not json")).not.toThrow();
    expect(reported).toEqual(["ws-server.cluster-parse"]);
    expect(handlers.broadcast).not.toHaveBeenCalled();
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
