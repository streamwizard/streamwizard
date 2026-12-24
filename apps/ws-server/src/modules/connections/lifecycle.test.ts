import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import type { ConnectionData } from "@/types/connections";

// What opening a socket sets up and closing it cleans up: its place in the
// user's room, and that a revoke of its user or its ingest node ends it.

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";

const serviceAuth = await import("@/middleware/service-auth");
const { rooms } = await import("@/modules/rooms/rooms");
const { getBotSockets } = await import("@/modules/monitor/broadcast");
const ingestNodes = await import("@repo/supabase/queries/ingest/nodes");
const { revokeUser, sweepCredentials, REVOKED_CLOSE_CODE } = await import("@/modules/revoke/revoke");
const { revokeRoutes } = await import("@/modules/revoke/routes");
const { websocketHandlers } = await import("./socket");

let connections = 0;

/** Opens a socket the way the server does. close() ends in the close handler, like Bun's. */
function open(data: Partial<ConnectionData> & Pick<ConnectionData, "role" | "userId">) {
  const closedWith: number[] = [];
  const ws = {
    data: { channels: new Set(), connectedAt: Date.now(), connId: `lifecycle-${++connections}`, ...data },
    send: () => 0,
    close: (code: number) => {
      closedWith.push(code);
      websocketHandlers.close(ws);
    },
  } as unknown as ServerWebSocket<ConnectionData>;
  websocketHandlers.open(ws);
  return { ws, closedWith };
}

const subscriber = (userId: string) => open({ role: "subscriber", userId, credential: { kind: "session", token: "jwt" } });

describe("a subscriber", () => {
  test("shares one room per user, which goes away with its last socket", () => {
    const first = subscriber("lifecycle-room");
    const second = subscriber("lifecycle-room");
    expect(rooms.get("lifecycle-room")?.subscribers).toEqual(new Set([first.ws, second.ws]));

    websocketHandlers.close(first.ws);
    expect(rooms.get("lifecycle-room")?.subscribers).toEqual(new Set([second.ws]));
    websocketHandlers.close(second.ws);
    expect(rooms.has("lifecycle-room")).toBe(false);
  });

  test("is closed when its user is revoked, and only then", async () => {
    const revoked = subscriber("lifecycle-revoked");
    const other = subscriber("lifecycle-other");

    expect(await revokeUser("lifecycle-revoked", "all")).toBe(1);
    expect(revoked.closedWith).toEqual([REVOKED_CLOSE_CODE]);
    expect(other.closedWith).toEqual([]);

    // A closed socket is no longer there to revoke.
    websocketHandlers.close(other.ws);
    expect(await revokeUser("lifecycle-other", "all")).toBe(0);
  });
});

describe("an ingest node", () => {
  const NODE_A = "aaaaaaaa-0000-4000-8000-00000000000a";
  const NODE_B = "bbbbbbbb-0000-4000-8000-00000000000b";

  beforeAll(() => {
    spyOn(serviceAuth, "serviceAuthConfigured").mockReturnValue(true);
    spyOn(serviceAuth, "authorizeService").mockResolvedValue({ ok: true } as Awaited<ReturnType<typeof serviceAuth.authorizeService>>);
  });

  afterAll(() => {
    mock.restore();
  });

  const nodeSocket = (ingestNodeId: string) => open({ role: "ingest-node", userId: "_bot", ingestNodeId });

  test("loses its socket within the minute once it isn't linked any more", async () => {
    const linked = spyOn(ingestNodes, "selectLinkedIngestNodeIds").mockRejectedValueOnce(new Error("db down"));
    const [revoked, other] = [nodeSocket(NODE_A), nodeSocket(NODE_B)];

    // A failed read says nothing about the nodes.
    expect(await sweepCredentials()).toBe(0);

    linked.mockResolvedValue([NODE_B]);
    expect(await sweepCredentials()).toBe(1);
    expect(revoked.closedWith).toEqual([REVOKED_CLOSE_CODE]);
    expect(other.closedWith).toEqual([]);
    websocketHandlers.close(other.ws);
  });

  test("loses every socket when it is revoked, and no other node does", async () => {
    const revoked = [nodeSocket(NODE_A), nodeSocket(NODE_A)];
    const other = nodeSocket(NODE_B);

    const path = `/internal/ingest-nodes/${NODE_A}/revoke`;
    const res = await revokeRoutes(new Request(`http://ws.test${path}`, { method: "POST" }), path);

    expect(await res?.json()).toEqual({ ok: true, closed: 2 });
    expect(revoked.map((socket) => socket.closedWith)).toEqual([[REVOKED_CLOSE_CODE], [REVOKED_CLOSE_CODE]]);
    expect(other.closedWith).toEqual([]);
    const connected = new Set(getBotSockets().values());
    expect(revoked.map((socket) => connected.has(socket.ws))).toEqual([false, false]);
    expect(connected.has(other.ws)).toBe(true);
    websocketHandlers.close(other.ws);
  });
});
