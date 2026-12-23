import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { connect, type Socket } from "node:net";

// The limits of lib/limits.ts on a real server: Bun enforces the message size
// and the unsent data, the upgrade the number of sockets and dials.

process.env.NODE_ENV = "development";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY ??= "test-secret";

/** An overlay link of `owner`: 64 hex characters. */
const link = (owner: string, overlay = 1) => Buffer.from(`${owner}:${overlay}`).toString("hex").padEnd(64, "0");
const BAD_LINK = "f".repeat(64);

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  getOverlayRoom: async (_client: unknown, token: string) => {
    if (token === BAD_LINK) return { data: null };
    const [owner, overlay] = Buffer.from(token, "hex").toString().replaceAll("\0", "").split(":");
    // A widget type this server doesn't know, so the "test" events below arrive.
    return { data: { id: `${owner}-overlay-${overlay}`, user_id: owner, items: [{ type: "test_widget", widget_id: null }] } };
  },
  selectOverlayRooms: async () => ({ data: [], error: null }),
}));

const { fetch: handle, websocket } = await import("@/app");
const { broadcastToRoom, rooms } = await import("@/modules/rooms/rooms");
const { MAX_BAD_TOKENS_PER_MINUTE, MAX_SOCKETS_PER_OVERLAY, MAX_SOCKETS_PER_USER, MAX_UNSENT_BYTES } = await import("@/lib/limits");

let server: Bun.Server<never>;
const open: WebSocket[] = [];

beforeAll(() => {
  spyOn(console, "log").mockImplementation(() => {});
  server = Bun.serve({ port: 0, fetch: handle, websocket } as never);
});
afterEach(() => {
  for (const ws of open.splice(0)) ws.close();
});
afterAll(async () => {
  await server.stop(true);
  mock.restore();
});

/** As the proxy on our own network passes a visitor's request on. */
const through = (address: string, extra: Record<string, string> = {}) => ({ "x-forwarded-for": address, ...extra });

/** Dials as a browser source does. Resolves with the open socket, or null when the server refused it. */
function dial(token: string, address: string): Promise<WebSocket | null> {
  const ws = new WebSocket(`${server.url}ws?role=subscriber&token=${token}`.replace("http", "ws"), { headers: through(address) } as never);
  return new Promise((resolve) => {
    ws.onopen = () => {
      open.push(ws);
      resolve(ws);
    };
    ws.onclose = () => resolve(null);
  });
}

/** The status of an upgrade that is expected to be refused. */
async function refusal(token: string, headers: Record<string, string>): Promise<number> {
  const res = await fetch(`${server.url}ws?role=subscriber&token=${token}`, {
    headers: { ...headers, upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" },
  });
  return res.status;
}

const opened = (dials: (WebSocket | null)[]) => dials.filter((ws) => ws !== null).length;

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}

describe("message size", () => {
  test("a message of 2 MB closes the connection, one of 200 KB doesn't", async () => {
    const ws = (await dial(link("size"), "192.0.2.10"))!;
    const closed = new Promise((resolve) => (ws.onclose = resolve));
    ws.send("a".repeat(200 * 1024));
    ws.send("b".repeat(2 * 1024 * 1024));
    await closed;
    await waitFor(() => !rooms.has("size"));
  });
});

describe("unsent data", () => {
  let client: Socket;
  afterEach(() => client.destroy());

  test("a connection that stops reading is closed once too much waits for it", async () => {
    const { hostname, port } = server;
    client = connect(port!, hostname!);
    client.on("error", () => {});
    client.write(
      `GET /ws?role=subscriber&token=${link("slow")} HTTP/1.1\r\nHost: ws.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    await waitFor(() => rooms.has("slow"));
    client.pause();

    const [socket] = rooms.get("slow")!.subscribers;
    const reader = (await dial(link("slow"), "192.0.2.11"))!;
    const payload = "x".repeat(100 * 1024);
    let largest = 0;
    for (let i = 0; i < 500 && rooms.get("slow")!.subscribers.has(socket!); i++) {
      broadcastToRoom(rooms.get("slow")!, "test", payload);
      largest = Math.max(largest, socket!.getBufferedAmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(rooms.get("slow")!.subscribers.has(socket!)).toBe(false);
    expect(largest).toBeLessThan(MAX_UNSENT_BYTES + 2 * payload.length);
    // The one that does read stays.
    expect(reader.readyState).toBe(WebSocket.OPEN);
  });
});

describe("open sockets", () => {
  test("the 21st socket of one overlay link is refused, also when all dial at once", async () => {
    expect(MAX_SOCKETS_PER_OVERLAY).toBe(20);
    const dials = await Promise.all(Array.from({ length: 25 }, () => dial(link("one-link"), "192.0.2.20")));
    expect(opened(dials)).toBe(MAX_SOCKETS_PER_OVERLAY);
    expect(await refusal(link("one-link"), through("192.0.2.20"))).toBe(429);

    // Another overlay of the same user still opens, and a socket that closes makes room.
    expect(await dial(link("one-link", 2), "192.0.2.20")).not.toBeNull();
    dials.find((ws) => ws !== null)!.close();
    await waitFor(() => rooms.get("one-link")!.subscribers.size === MAX_SOCKETS_PER_OVERLAY);
    expect(await dial(link("one-link"), "192.0.2.20")).not.toBeNull();
  });

  test("all sockets of one user together have a limit, and only theirs", async () => {
    const overlays = Math.ceil(MAX_SOCKETS_PER_USER / 10) + 1;
    const dials = await Promise.all(Array.from({ length: overlays * 10 }, (_, i) => dial(link("many", 1 + (i % overlays)), "192.0.2.30")));
    expect(opened(dials)).toBe(MAX_SOCKETS_PER_USER);
    expect(await refusal(link("many", 99), through("192.0.2.31"))).toBe(429);
    expect(await dial(link("someone-else"), "192.0.2.31")).not.toBeNull();
  });
});

describe("dials per address", () => {
  test("bad tokens count for the address our proxy saw, whatever other headers say", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < MAX_BAD_TOKENS_PER_MINUTE + 5; i++) {
      statuses.push(await refusal(BAD_LINK, through("192.0.2.40", { "cf-connecting-ip": `198.51.100.${i}` })));
    }
    expect(statuses.slice(0, MAX_BAD_TOKENS_PER_MINUTE)).not.toContain(429);
    expect(new Set(statuses.slice(MAX_BAD_TOKENS_PER_MINUTE))).toEqual(new Set([429]));
    // The addresses it named aren't held up.
    expect(await refusal(BAD_LINK, through("198.51.100.1"))).toBe(401);
  });

  test("forty browser sources behind one address all get in after a restart", async () => {
    const dials = await Promise.all(Array.from({ length: 40 }, (_, i) => dial(link("restart", i % 10), "192.0.2.50")));
    expect(opened(dials)).toBe(40);
  });
});
