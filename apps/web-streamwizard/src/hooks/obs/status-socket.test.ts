import { expect, test } from "bun:test";
import { connectStatusSocket, type SocketLike } from "./status-socket";

const CLOSE = {} as CloseEvent;
const EV = {} as Event;

function harness(tokens: (string | null)[] = []) {
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  const sockets: (SocketLike & { token: string; closed: boolean })[] = [];
  const messages: string[] = [];
  const connected: boolean[] = [];
  let n = 0;
  const stop = connectStatusSocket({
    getToken: async () => (tokens.length ? tokens.shift()! : `t${++n}`),
    open: (token) => {
      const s = { token, closed: false, onopen: null, onmessage: null, onclose: null, onerror: null, close: () => (s.closed = true) } as SocketLike & {
        token: string;
        closed: boolean;
      };
      sockets.push(s);
      return s;
    },
    onMessage: (d) => messages.push(d),
    onConnected: (c) => connected.push(c),
    setTimer: (fn, ms) => {
      const t = { fn, ms, id: timers.length };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      timers[id as number]!.fn = () => {
        throw new Error("cleared timer fired");
      };
    },
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { timers, sockets, messages, connected, stop, tick };
}

test("reconnects with backoff and a fresh token each time", async () => {
  const h = harness();
  await h.tick();
  expect(h.sockets.map((s) => s.token)).toEqual(["t1"]);
  for (const expected of [1000, 2000, 4000, 8000, 10000, 10000]) {
    h.sockets.at(-1)!.onclose!(CLOSE);
    expect(h.timers.at(-1)!.ms).toBe(expected);
    h.timers.at(-1)!.fn();
    await h.tick();
  }
  expect(h.sockets.map((s) => s.token)).toEqual(["t1", "t2", "t3", "t4", "t5", "t6", "t7"]);
  expect(h.connected).toEqual([false, false, false, false, false, false]);
});

test("a message resets the backoff and is passed on", async () => {
  const h = harness();
  await h.tick();
  h.sockets[0]!.onclose!(CLOSE);
  h.timers[0]!.fn();
  await h.tick();
  h.sockets[1]!.onopen!(EV);
  h.sockets[1]!.onmessage!({ data: "hi" } as MessageEvent);
  h.sockets[1]!.onclose!(CLOSE);
  expect(h.messages).toEqual(["hi"]);
  expect(h.connected).toEqual([false, true, false]);
  expect(h.timers.at(-1)!.ms).toBe(1000);
});

test("no token waits and tries again", async () => {
  const h = harness([null]);
  await h.tick();
  expect(h.sockets).toHaveLength(0);
  expect(h.timers[0]!.ms).toBe(1000);
  h.timers[0]!.fn();
  await h.tick();
  expect(h.sockets).toHaveLength(1);
});

test("stop closes the socket and leaves no timer", async () => {
  const h = harness();
  await h.tick();
  h.sockets[0]!.onclose!(CLOSE);
  h.stop();
  expect(() => h.timers[0]!.fn()).toThrow("cleared timer fired");

  const h2 = harness();
  await h2.tick();
  h2.stop();
  expect(h2.sockets[0]!.closed).toBe(true);
  h2.sockets[0]!.onclose!(CLOSE);
  expect(h2.timers).toHaveLength(0);
  expect(h2.connected).toEqual([]);
});

test("stop during the token fetch opens nothing", async () => {
  const h = harness();
  h.stop();
  await h.tick();
  expect(h.sockets).toHaveLength(0);
  expect(h.timers).toHaveLength(0);
});
