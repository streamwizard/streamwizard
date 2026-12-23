import { expect, test } from "bun:test";
import { type ConnectState, DIAL_TIMEOUT_MS, MAX_AUTO_RETRIES, RETRY_DELAY_MS, createConnectLoop } from "./connect-loop";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A loop on a fake clock; `urls` answers each ticket request in turn ("silent" never does), then keeps working. */
function harness(urls: ("ok" | "refused" | "silent")[] = []) {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const sockets: { connected: () => void; closed: () => void; closes: number }[] = [];
  let state: ConnectState = { status: "closed", isAutoRetrying: false, hasTimedOut: false };
  let requests = 0;
  let nextTimer = 0;
  const loop = createConnectLoop({
    getUrl: async () => {
      requests++;
      const answer = urls.shift() ?? "ok";
      if (answer === "refused") throw new Error("Too many ticket requests, try again later");
      if (answer === "silent") return new Promise<string>(() => {});
      return `wss://node.test/${requests}`;
    },
    open: (_url, on) => {
      const socket = { ...on, closes: 0 };
      sockets.push(socket);
      return { close: () => void socket.closes++ };
    },
    onState: (next) => {
      state = next;
    },
    setTimer: (fn, ms) => {
      timers.set(++nextTimer, { fn, ms });
      return nextTimer;
    },
    clearTimer: (id) => void timers.delete(id as number),
  });
  return {
    loop,
    sockets,
    timers,
    state: () => state,
    requests: () => requests,
    /** Runs the one timer that is waiting: the pause before the next try, or the limit of a dial. */
    async wait(ms = RETRY_DELAY_MS) {
      const [[id, timer]] = [...timers] as [[number, { fn: () => void; ms: number }]];
      expect(timer.ms).toBe(ms);
      timers.delete(id);
      timer.fn();
      await tick();
    },
  };
}

test("keeps trying while OBS boots, and connects when it is up", async () => {
  const h = harness();
  h.loop.connect();
  await tick();
  h.sockets[0]!.closed();
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: true, hasTimedOut: false });
  await h.wait();
  h.sockets[1]!.connected();
  expect(h.state()).toEqual({ status: "open", isAutoRetrying: false, hasTimedOut: false });
});

test("a refused ticket during the boot is one more failed try, not the last one", async () => {
  const h = harness(["ok", "refused"]);
  h.loop.connect();
  await tick();
  h.sockets[0]!.closed();
  await h.wait();
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: true, hasTimedOut: false });
  await h.wait();
  h.sockets[1]!.connected();
  expect(h.state().status).toBe("open");
});

test("gives up after the last try, and reconnect starts over", async () => {
  const h = harness(Array(MAX_AUTO_RETRIES).fill("refused"));
  h.loop.connect();
  await tick();
  for (let i = 1; i < MAX_AUTO_RETRIES; i++) await h.wait();
  expect(h.requests()).toBe(30);
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: false, hasTimedOut: true });
  expect(h.timers.size).toBe(0);

  h.loop.reconnect();
  expect(h.state()).toEqual({ status: "connecting", isAutoRetrying: false, hasTimedOut: false });
  await tick();
  h.sockets[0]!.closed();
  expect(h.state().isAutoRetrying).toBe(true);
});

test("a close after OBS connected does not dial again", async () => {
  const h = harness();
  h.loop.connect();
  await tick();
  h.sockets[0]!.connected();
  h.sockets[0]!.closed();
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: false, hasTimedOut: false });
  expect(h.timers.size).toBe(0);
});

test("disconnect ends the tries at every stage", async () => {
  // Between two tries.
  const waiting = harness(["refused"]);
  waiting.loop.connect();
  await tick();
  waiting.loop.disconnect();
  expect(waiting.state()).toEqual({ status: "closed", isAutoRetrying: false, hasTimedOut: false });
  expect(waiting.timers.size).toBe(0);

  // While the ticket is on its way.
  const ticket = harness();
  ticket.loop.connect();
  ticket.loop.disconnect();
  await tick();
  expect(ticket.sockets).toHaveLength(0);
  expect(ticket.state().status).toBe("closed");

  // While the socket is opening.
  const opening = harness();
  opening.loop.connect();
  await tick();
  opening.loop.disconnect();
  expect(opening.sockets[0]!.closes).toBe(1);
  opening.sockets[0]!.closed();
  expect(opening.state()).toEqual({ status: "closed", isAutoRetrying: false, hasTimedOut: false });
  expect(opening.timers.size).toBe(0);

  // And it can be dialed again.
  opening.loop.connect();
  await tick();
  expect(opening.sockets).toHaveLength(2);
});

test("dials once at a time", async () => {
  const h = harness();
  h.loop.connect();
  h.loop.connect();
  await tick();
  h.loop.reconnect();
  await tick();
  expect(h.requests()).toBe(1);
});

test("a socket OBS never answers on is closed after its limit, and the next try can connect", async () => {
  const h = harness();
  h.loop.connect();
  await tick();
  await h.wait(DIAL_TIMEOUT_MS);
  expect(h.sockets[0]!.closes).toBe(1);
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: true, hasTimedOut: false });

  await h.wait();
  // What the first socket still says no longer counts.
  h.sockets[0]!.connected();
  h.sockets[0]!.closed();
  expect(h.state().status).toBe("connecting");
  h.sockets[1]!.connected();
  expect(h.state()).toEqual({ status: "open", isAutoRetrying: false, hasTimedOut: false });
  expect(h.timers.size).toBe(0);
});

test("a ticket that never comes counts as a failed try", async () => {
  const h = harness(["silent"]);
  h.loop.connect();
  await tick();
  await h.wait(DIAL_TIMEOUT_MS);
  expect(h.state().isAutoRetrying).toBe(true);
  await h.wait();
  h.sockets[0]!.connected();
  expect(h.state().status).toBe("open");
});

test("a node that never answers is given up on after the same 90 seconds", async () => {
  const h = harness(Array(MAX_AUTO_RETRIES).fill("silent"));
  h.loop.connect();
  let waited = 0;
  while (h.timers.size > 0) {
    const { ms } = [...h.timers.values()][0]!;
    waited += ms;
    await h.wait(ms);
  }
  expect(h.state()).toEqual({ status: "closed", isAutoRetrying: false, hasTimedOut: true });
  expect(waited).toBeLessThanOrEqual(90_000);
  expect(waited).toBeGreaterThan(80_000);
});
