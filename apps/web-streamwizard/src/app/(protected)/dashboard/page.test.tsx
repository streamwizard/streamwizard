import { afterAll, expect, mock, spyOn, test } from "bun:test";
import * as server from "@repo/supabase/next/server";
import * as auth from "@/lib/auth";
import * as session from "@/lib/session";

mock.module("server-only", () => ({}));
spyOn(session, "getSessionUser").mockResolvedValue({ id: "user-1", created_at: "2025-01-01T00:00:00Z" } as never);
spyOn(auth, "resolveBroadcasterId").mockResolvedValue("1001");
const createClient = spyOn(server, "createClient");
afterAll(() => mock.restore());

const { default: DashboardPage } = await import("./page");

/** A client on which the read of the latest stream fails and everything else finds nothing. */
function clientWithoutStreams(error: Error) {
  const query = (table: string): unknown =>
    new Proxy(() => {}, {
      get: (_target, key) =>
        key === "then"
          ? (resolve: (answer: unknown) => void) =>
              resolve({ data: null, count: 0, error: table === "broadcaster_live_status" ? error : null })
          : query(table),
      apply: () => query(table),
    });
  return { from: query, rpc: query };
}

test("streams that can't be read are an error for the error screen, not the checklist of someone who never streamed", async () => {
  const failed = new Error("statement timeout");
  createClient.mockResolvedValue(clientWithoutStreams(failed) as never);
  await expect(DashboardPage()).rejects.toBe(failed);
});
