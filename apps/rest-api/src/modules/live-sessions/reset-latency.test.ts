import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import * as sessionQueries from "@repo/supabase/queries/ingest/user-sessions";
import * as wsClient from "@repo/ws-client";
import type { BroadcastResult } from "@repo/ws-client";
import { type Answer, answerOf, call, reports, resetLive, USER_A, USER_B } from "./live.fixture";

const { resetLatencyResetLimits } = await import("./reset-latency");

// "Reset delay" on the dashboard, with ws-server's answers.

const openSessions = spyOn(sessionQueries, "listOpenIngestSessionIdsForUser");
const wsServer = spyOn(wsClient, "resetIngestLatencyOnWs");
const reset = (user?: number | null) => call("POST", "/ingest-sessions/reset-latency", { user });

/** Open streams per account, and what ws-server says for one when that isn't "ok". */
let streams: Record<string, string[]>;
let results: Record<string, BroadcastResult>;
beforeEach(() => {
  setSystemTime(new Date("2026-12-24T10:00:00Z"));
  resetLive();
  resetLatencyResetLimits();
  streams = { [USER_A]: ["a1", "a2"], [USER_B]: ["b1"] };
  results = {};
  openSessions.mockReset().mockImplementation(async (_client, userId) => streams[userId] ?? []);
  wsServer.mockReset().mockImplementation(async (id) => results[id] ?? { ok: true });
});
afterEach(() => void setSystemTime());

const status = (code: number): BroadcastResult => ({ ok: false, reason: "status", status: code });

describe("POST /api/live/ingest-sessions/reset-latency", () => {
  test("resets the user's own running streams, and no one else's", async () => {
    const res = await reset();
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await answerOf(res)).toEqual([200, { reset: 2 }]);
    expect(wsServer.mock.calls.map(([id]) => id)).toEqual(["a1", "a2"]);
  });

  test("counts the ones whose node got it", async () => {
    results.a2 = status(503);
    expect(await answerOf(await reset())).toEqual([200, { reset: 1 }]);
  });

  test("says when no node got it, and reports only what isn't normal", async () => {
    const unreachable: Answer = [503, { error: "Could not reach the stream's server", code: "unreachable" }];
    Object.assign(results, { a1: status(503), a2: status(404) });
    expect(await answerOf(await reset())).toEqual(unreachable);
    expect(reports).toEqual([]);
    results.a1 = status(500);
    expect(await answerOf(await reset())).toEqual(unreachable);
    expect(reports).toHaveLength(1);
  });

  test("says when nothing is running", async () => {
    streams = {};
    expect(await answerOf(await reset())).toEqual([404, { error: "No running stream", code: "no_session" }]);
    expect(wsServer).not.toHaveBeenCalled();
  });

  test("a failed read is a 500, not 'nothing is running'", async () => {
    openSessions.mockRejectedValue(new Error("database down"));
    expect(await answerOf(await reset())).toEqual([500, { error: "Could not reset the delay", code: "failed" }]);
  });

  test("needs a signed-in user", async () => {
    expect((await reset(null)).status).toBe(401);
    expect(openSessions).not.toHaveBeenCalled();
  });

  test("10 a minute", async () => {
    for (let i = 0; i < 10; i++) expect((await reset()).status).toBe(200);
    const res = await reset();
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(await answerOf(res)).toEqual([429, { error: "Too many attempts. Try again later." }]);
    expect((await reset(2)).status).toBe(200);
  });
});
