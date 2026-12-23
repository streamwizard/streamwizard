import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createServiceTokenVerifier, resetSigningKey, type ServiceJwk, type ServiceTokenVerifier } from "@repo/service-token";

let isAdmin = true;
mock.module("@/lib/auth/assert-admin", () => ({
  assertAdmin: async () => {
    if (!isAdmin) throw new Error("Not authorized");
    return "admin-user";
  },
}));

const { runMonitorSocket } = await import("@/lib/monitor/monitor-socket");

class FakeSocket {
  static opened: FakeSocket[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.opened.push(this);
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

const realWebSocket = globalThis.WebSocket;
let verify: ServiceTokenVerifier;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const kid = "test-web-admin";
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid, alg: "EdDSA", svc: "web-admin" });
  resetSigningKey();
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  verify = createServiceTokenVerifier({ keys: [{ ...pub, kid, alg: "EdDSA", svc: "web-admin" } as ServiceJwk] }, "ws-server");
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});

afterAll(() => {
  globalThis.WebSocket = realWebSocket;
  delete process.env.WS_SERVICE_SIGNING_JWK;
  resetSigningKey();
});

beforeEach(() => {
  isAdmin = true;
  FakeSocket.opened = [];
});

/** Waits for `condition` itself, so a busy machine only makes the test slower. */
async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met within 2 seconds");
    await new Promise((r) => setTimeout(r, 1));
  }
}

describe("runMonitorSocket", () => {
  test("dials role=monitor with a freshly minted monitor token", async () => {
    const statuses: string[] = [];
    const messages: unknown[] = [];
    const stop = runMonitorSocket("ws://ws.test", { onStatus: (s) => statuses.push(s), onMessage: (m) => messages.push(m) });
    await waitFor(() => FakeSocket.opened.length > 0);

    const [socket] = FakeSocket.opened;
    const url = new URL(socket!.url);
    expect(url.origin + url.pathname).toBe("ws://ws.test/ws");
    expect(url.searchParams.get("role")).toBe("monitor");
    expect((await verify(url.searchParams.get("token")!, "monitor")).service).toBe("web-admin");

    socket!.onopen?.();
    socket!.onmessage?.({ data: '{"kind":"snapshot"}' });
    socket!.onmessage?.({ data: "not json" });
    expect(statuses).toEqual(["connecting", "connected"]);
    expect(messages).toEqual([{ kind: "snapshot" }]);
    stop();
  });

  test("an open socket that goes silent is disconnected, and dialled again", async () => {
    // Every timer runs a hundred times as fast: the server's snapshots come each 50 ms.
    const realSetTimeout = globalThis.setTimeout;
    const fast = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms / 100)) as typeof setTimeout);
    const statuses: string[] = [];
    const stop = runMonitorSocket("ws://ws.test", { onStatus: (s) => statuses.push(s), onMessage: () => {} });
    await waitFor(() => FakeSocket.opened.length === 1);
    FakeSocket.opened[0]!.onopen?.();
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(50);
      FakeSocket.opened[0]!.onmessage?.({ data: '{"kind":"snapshot"}' });
    }
    expect(statuses).toEqual(["connecting", "connected"]);

    await waitFor(() => FakeSocket.opened.length === 2);
    expect(FakeSocket.opened[0]!.closed).toBe(true);
    expect(statuses.at(2)).toBe("disconnected");
    expect(statuses.at(-1)).toBe("connecting");
    stop();
    fast.mockRestore();
  });

  test("no socket when the token is refused; it retries instead", async () => {
    isAdmin = false;
    const statuses: string[] = [];
    const stop = runMonitorSocket("ws://ws.test", { onStatus: (s) => statuses.push(s), onMessage: () => {} });
    await waitFor(() => statuses.includes("disconnected"));
    expect(FakeSocket.opened).toHaveLength(0);
    expect(statuses).toEqual(["connecting", "disconnected"]);
    stop();
  });

  test("teardown while the token is minting opens nothing, and teardown after closes quietly", async () => {
    runMonitorSocket("ws://torn-down.test", { onStatus: () => {}, onMessage: () => {} })();

    const statuses: string[] = [];
    const stop = runMonitorSocket("ws://ws.test", { onStatus: (s) => statuses.push(s), onMessage: () => {} });
    await waitFor(() => FakeSocket.opened.some((s) => s.url.startsWith("ws://ws.test")));
    // Long enough for the torn-down one to have dialled too, if it still would.
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(FakeSocket.opened).toHaveLength(1);
    expect(FakeSocket.opened[0]!.url).toStartWith("ws://ws.test");
    expect(FakeSocket.opened[0]!.closed).toBe(true);
    expect(statuses).toEqual(["connecting"]);
  });
});
