import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import * as server from "@repo/supabase/next/server";
import * as auth from "@/lib/auth";
import * as session from "@/lib/session";

mock.module("server-only", () => ({}));
spyOn(session, "getSessionUser").mockResolvedValue({ id: "user-1", created_at: "2025-01-01T00:00:00Z" } as never);
spyOn(auth, "resolveBroadcasterId").mockResolvedValue("1001");
const preferences = spyOn(session, "getSessionPreferencesRow").mockResolvedValue(null);
const createClient = spyOn(server, "createClient");
afterAll(() => mock.restore());

const { default: DashboardPage } = await import("./page");

const at = (query: { onboarding?: string } = {}) => ({ searchParams: Promise.resolve(query) });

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
  await expect(DashboardPage(at())).rejects.toBe(failed);
});

test("someone who turned their stream stats off goes to their clips, before anything about a stream is read", async () => {
  preferences.mockResolvedValue({ show_stream_stats: false } as never);
  createClient.mockClear();
  const destination = async (query?: { onboarding: string }) => {
    const error = await DashboardPage(at(query)).catch((thrown: unknown) => thrown);
    return getURLFromRedirectError(error as never);
  };
  expect(await destination()).toBe("/dashboard/clips");
  expect(await destination({ onboarding: "discord" })).toBe("/dashboard/clips?onboarding=discord");
  expect(createClient).not.toHaveBeenCalled();
});
