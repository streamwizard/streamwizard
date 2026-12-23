import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import type { BotBroadcastMessage } from "@repo/types/overlay-ws";

let reported: { context: string; extra?: Record<string, unknown> }[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));

const { OverlayWsClient } = await import("./overlay-ws-client");

class FakeSocket {
  readyState: number = WebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.onclose?.();
  }
  open() {
    this.readyState = WebSocket.OPEN;
    this.onopen?.();
  }
}

const message = { userId: "u1", type: "channel.follow", payload: {} } as BotBroadcastMessage;

/** Lets the async dial (await authHeader) finish. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Moves the clock second by second. `onDial` runs for each new socket, as ws-server's answer to it. */
async function pass(seconds: number, sockets: FakeSocket[], onDial: (socket: FakeSocket) => void) {
  for (let i = 0; i < seconds; i++) {
    const before = sockets.length;
    jest.advanceTimersByTime(1000);
    await flush();
    for (const socket of sockets.slice(before)) onDial(socket);
  }
}
const refuse = (socket: FakeSocket) => socket.close();

async function connected() {
  const sockets: FakeSocket[] = [];
  const client = new OverlayWsClient(() => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  client.connect("ws://ws.test", async () => "Bearer t");
  await flush();
  sockets[0]!.open();
  return { client, sockets };
}

beforeEach(() => {
  jest.useFakeTimers();
  reported = [];
  spyOn(console, "log").mockImplementation(() => {});
  spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("OverlayWsClient", () => {
  test("a connection that stays down is reported after a minute, then hourly, with what was lost", async () => {
    const { client, sockets } = await connected();
    client.send(message);
    sockets[0]!.close();
    client.send(message);
    client.send(message);

    await pass(55, sockets, refuse);
    expect(reported).toEqual([]);
    await pass(45, sockets, refuse);
    expect(reported).toEqual([{ context: "overlay-ws.disconnected", extra: { downForSeconds: 61, lostPushes: 2 } }]);

    await pass(50 * 60, sockets, refuse);
    expect(reported).toHaveLength(1);
    await pass(15 * 60, sockets, refuse);
    expect(reported).toHaveLength(2);
  });

  test("a short reconnect is not reported, but the pushes it lost are logged", async () => {
    const { client, sockets } = await connected();
    sockets[0]!.close();
    client.send(message);
    await pass(5, sockets, (socket) => socket.open());

    client.send(message);
    expect(sockets.at(-1)!.sent).toHaveLength(1);
    expect(reported).toEqual([]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith("[overlay-ws-client] reconnected; overlay pushes lost: 1");

    // The next outage starts counting from zero.
    await pass(120, sockets, refuse);
    sockets.at(-1)!.close();
    await pass(30, sockets, refuse);
    expect(reported).toEqual([]);
  });

  test("a reconnect that lost nothing is quiet", async () => {
    const { sockets } = await connected();
    sockets[0]!.close();
    await pass(5, sockets, (socket) => socket.open());
    expect(console.warn).not.toHaveBeenCalled();
  });

  test("a connection that keeps dropping logs its losses once a minute", async () => {
    const { client, sockets } = await connected();
    sockets[0]!.close();
    await pass(50, sockets, (socket) => {
      client.send(message);
      socket.open();
      socket.close();
    });
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test("shutting down reports nothing", async () => {
    const { client, sockets } = await connected();
    client.disconnect();
    await pass(120, sockets, refuse);
    expect(sockets).toHaveLength(1);
    expect(reported).toEqual([]);
  });
});
