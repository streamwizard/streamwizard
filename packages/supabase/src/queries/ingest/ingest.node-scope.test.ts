import { beforeEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { endIngestSession, getIngestSessionOwnersForNode } from "./ingest";
import {
  endOpenIngestSessionsForLiveSession,
  getEndedIngestSessionIds,
  getIngestSessionStateForNode,
  getNodesOfOpenIngestSessions,
} from "./node-sessions";

// rest-api and ws-server run these on the service role for one ingest node:
// a node ends and looks up only the sessions it opened itself.

let sessions: TestRow[];
let client: SupabaseClient<Database>;

beforeEach(() => {
  sessions = [
    { id: "session-a", node_id: "node-a", user_id: "u1", ended_at: null, last_bitrate_kbps: null },
    { id: "session-b", node_id: "node-b", user_id: "u2", ended_at: null, last_bitrate_kbps: null },
  ];
  client = createTestClient({ ingest_sessions: sessions });
});

test("endIngestSession ends the node's own session once", async () => {
  expect(await endIngestSession(client, "session-a", "node-a", 4000)).toEqual({ user_id: "u1", firstReport: true });
  const ended = { ...sessions[0] };
  expect(ended).toMatchObject({ ended_at: expect.any(String), last_bitrate_kbps: 4000 });

  expect(await endIngestSession(client, "session-a", "node-a", 0)).toEqual({ user_id: "u1", firstReport: false });
  expect(sessions[0]).toEqual(ended);
});

test("a session that a key change had ended keeps its end time and gets the bitrate of the node's first report", async () => {
  sessions[0]!.ended_at = "2026-01-01T00:00:00Z";
  expect(await endIngestSession(client, "session-a", "node-a", 4000)).toEqual({ user_id: "u1", firstReport: true });
  const reported = { ...sessions[0] };
  expect(reported).toMatchObject({ ended_at: "2026-01-01T00:00:00Z", last_bitrate_kbps: 4000 });

  expect(await endIngestSession(client, "session-a", "node-a", 0)).toEqual({ user_id: "u1", firstReport: false });
  expect(sessions[0]).toEqual(reported);
});

test("endIngestSession answers another node's session like a missing one and leaves it open", async () => {
  expect(await endIngestSession(client, "session-b", "node-a", 0)).toBeNull();
  expect(sessions[1]).toMatchObject({ ended_at: null, last_bitrate_kbps: null });

  // Also once that session has ended.
  sessions[1]!.ended_at = "2026-01-01T00:00:00Z";
  expect(await endIngestSession(client, "session-b", "node-a", 0)).toBeNull();
  expect(sessions[1]!.last_bitrate_kbps).toBeNull();
});

test("getIngestSessionOwnersForNode leaves out another node's sessions", async () => {
  expect(await getIngestSessionOwnersForNode(client, ["session-a", "session-b"], "node-a")).toEqual(new Map([["session-a", "u1"]]));
});

test("getNodesOfOpenIngestSessions leaves out ended sessions and sessions without a node", async () => {
  sessions.push(
    { id: "session-c", node_id: null, user_id: "u3", ended_at: null },
    { id: "session-d", node_id: "node-a", user_id: "u4", ended_at: "2026-01-01T00:00:00Z" },
  );
  expect(await getNodesOfOpenIngestSessions(client)).toEqual(new Map([["session-a", "node-a"], ["session-b", "node-b"]]));
});

test("getEndedIngestSessionIds names the ended ones, not one that is open or has no row", async () => {
  sessions.push({ id: "session-c", node_id: "node-a", user_id: "u3", ended_at: "2026-01-01T00:00:00Z" });
  sessions.push({ id: "session-d", node_id: "node-a", user_id: "u4", ended_at: "2026-01-01T00:00:00Z" });
  expect(await getEndedIngestSessionIds(client, ["session-a", "session-c", "session-gone"])).toEqual(new Set(["session-c"]));
});

test("getIngestSessionStateForNode answers for the node's own session, also after it ended", async () => {
  expect(await getIngestSessionStateForNode(client, "session-a", "node-a")).toMatchObject({ user_id: "u1", ended_at: null });
  sessions[0]!.ended_at = "2026-11-02T10:00:00.000Z";
  expect(await getIngestSessionStateForNode(client, "session-a", "node-a")).toMatchObject({ ended_at: "2026-11-02T10:00:00.000Z" });
  expect(await getIngestSessionStateForNode(client, "session-a", "node-b")).toBeNull();
});

describe("getIngestSessionStateForNode for a phone's session that the node left open", () => {
  const HOUR = 3_600_000;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const open = { ended_at: null, revoked_at: null, expires_at: ago(-HOUR) };
  const stateOf = (live: TestRow | null, ended_at: string | null = null) => {
    Object.assign(sessions[0]!, { protocol: "swl", live_sessions: live, ended_at });
    return getIngestSessionStateForNode(client, "session-a", "node-a");
  };

  test("is open while its live session is", async () => {
    expect(await stateOf(open)).toEqual({ user_id: "u1", ended_at: null });
  });

  test("ended when its live session did: ended, revoked or expired, whichever was first", async () => {
    const [first, later] = [ago(2 * HOUR), ago(HOUR)];
    expect(await stateOf({ ...open, ended_at: first })).toEqual({ user_id: "u1", ended_at: first });
    expect(await stateOf({ ...open, revoked_at: first })).toEqual({ user_id: "u1", ended_at: first });
    expect(await stateOf({ ...open, expires_at: first })).toEqual({ user_id: "u1", ended_at: first });
    expect(await stateOf({ ended_at: later, revoked_at: first, expires_at: later }, later)).toEqual({ user_id: "u1", ended_at: first });
    expect(await stateOf(open, first)).toEqual({ user_id: "u1", ended_at: first });
  });

  test("is no session any more once its live session was cleaned up", async () => {
    expect(await stateOf(null)).toBeNull();
  });
});

test("endOpenIngestSessionsForLiveSession ends this node's older open rows of that live session only", async () => {
  const live = (id: string, node_id: string, live_session_id: string | null, ended_at: string | null = null): TestRow => ({
    id,
    user_id: "u1",
    node_id,
    live_session_id,
    started_at: "2026-11-02T09:00:00.000Z",
    ended_at,
  });
  const rows = [
    live("open", "node-a", "live-1"),
    live("ended", "node-a", "live-1", "2026-11-02T10:00:00.000Z"),
    live("other-node", "node-b", "live-1"),
    live("other-session", "node-a", "live-2"),
    live("no-session", "node-a", null),
    { ...live("of-a-later-call", "node-a", "live-1"), started_at: "2026-11-02T12:00:00.000Z" },
  ];
  const asked = new Date("2026-11-02T12:00:00.000Z");
  const ended = await endOpenIngestSessionsForLiveSession(createTestClient({ ingest_sessions: rows }), "live-1", "node-a", asked);
  expect(ended.map((row) => row.id)).toEqual(["open"]);
  expect(rows.map((row) => row.ended_at)).toEqual([expect.any(String), "2026-11-02T10:00:00.000Z", null, null, null, null]);
});
