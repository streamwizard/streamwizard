import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mintWsUrl } from "./ws-ticket";

afterEach(() => mock.restore());

test("asking a node for a ticket ends when the node doesn't answer", async () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => realTimeout(ms === 10_000 ? 20 : ms));
  const silent = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
  try {
    const url = mintWsUrl(`http://127.0.0.1:${silent.port}`, {
      ticketPath: "/ticket",
      wsPath: "/ws",
      scope: "obsws",
      getToken: async () => "node-token",
    });
    expect(String(await url.catch((error) => error))).toContain("timed out");
  } finally {
    silent.stop(true);
  }
});
