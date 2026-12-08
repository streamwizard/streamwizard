import { describe, expect, mock, test } from "bun:test";

mock.module("@repo/sentry", () => ({ reportError: () => {} }));

const { keepConnected } = await import("./redis-bus");

/** Fake client: connect() follows the script (true = ok, false = refused). */
function factory(script: boolean[]) {
  const clients: { onclose: ((e: Error) => void) | null }[] = [];
  const create = () => {
    const ok = script.shift() ?? true;
    const client = {
      onclose: null as ((e: Error) => void) | null,
      connect: () => (ok ? Promise.resolve() : Promise.reject(new Error("refused"))),
      close: () => {},
    };
    clients.push(client);
    return client;
  };
  return { create, clients };
}

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("keepConnected resync", () => {
  test("a clean first connect does not resync", async () => {
    const { create } = factory([true]);
    let backs = 0;
    keepConnected("x", "t", async () => {}, () => backs++, create as never, 1);
    await wait();
    expect(backs).toBe(0);
  });

  test("a replica that booted with Redis down resyncs once the subscription comes up", async () => {
    const { create } = factory([false, false, true]);
    let backs = 0;
    keepConnected("x", "t", async () => {}, () => backs++, create as never, 1);
    await wait();
    expect(backs).toBe(1);
  });

  test("a lost connection resyncs on the reconnect", async () => {
    const { create, clients } = factory([true, true]);
    let backs = 0;
    keepConnected("x", "t", async () => {}, () => backs++, create as never, 1);
    await wait();
    clients[0]!.onclose!(new Error("gone"));
    await wait();
    expect(backs).toBe(1);
  });
});
