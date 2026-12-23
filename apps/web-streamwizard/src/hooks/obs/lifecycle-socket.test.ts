import { expect, test } from "bun:test";
import { type LifecycleSocketDeps, connectLifecycleSocket } from "./lifecycle-socket";
import type { SocketLike } from "./status-socket";

const CRASH = { instanceId: "inst-1", action: "error", at: "2026-01-01T00:00:00.000Z" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(tokens: (string | null)[] = []) {
  const timers: (() => void)[] = [];
  const sockets: SocketLike[] = [];
  const events: Parameters<LifecycleSocketDeps["onEvent"]>[0][] = [];
  let looks = 0;
  const stop = connectLifecycleSocket({
    getToken: async () => (tokens.length ? tokens.shift()! : "token"),
    open: () => {
      const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, onerror: null, close: () => {} };
      sockets.push(socket);
      return socket;
    },
    onEvent: (payload) => events.push(payload),
    onReconnected: () => looks++,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  return {
    events,
    looks: () => looks,
    stop,
    open: () => sockets.at(-1)!.onopen!({} as Event),
    drop: () => sockets.at(-1)!.onclose!({} as CloseEvent),
    say: (data: string) => sockets.at(-1)!.onmessage!({ data } as MessageEvent),
    async retry() {
      timers.at(-1)!();
      await tick();
    },
  };
}

const frame = (payload: unknown, type = "streamwizard.obs_instance_lifecycle") => JSON.stringify({ type, payload });

test("a crash after a dropped connection still arrives", async () => {
  const h = harness();
  await tick();
  h.open();
  h.drop();
  await h.retry();
  h.open();
  h.say(frame(CRASH));
  expect(h.events).toEqual([CRASH as never]);
});

test("asks for a fresh look after a reconnect, not after the first connect", async () => {
  const h = harness();
  await tick();
  h.open();
  expect(h.looks()).toBe(0);
  h.drop();
  await h.retry();
  h.open();
  expect(h.looks()).toBe(1);
});

test("asks for a fresh look when the first connect had to wait for a session", async () => {
  const h = harness([null]);
  await tick();
  await h.retry();
  h.open();
  expect(h.looks()).toBe(1);
});

test("passes on lifecycle events only", async () => {
  const h = harness();
  await tick();
  h.open();
  h.say("not json");
  h.say(frame(CRASH, "streamwizard.auto_switcher_status"));
  h.say(frame({ ...CRASH, action: "exploded" }));
  expect(h.events).toEqual([]);
});
