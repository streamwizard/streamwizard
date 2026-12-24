import { beforeEach, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { endIngestSession, getIngestSessionOwnersForNode } from "./ingest";
import { getNodesOfOpenIngestSessions } from "./node-sessions";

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
  expect(await endIngestSession(client, "session-a", "node-a", 4000)).toEqual({ user_id: "u1", endedNow: true });
  const ended = { ...sessions[0] };
  expect(ended).toMatchObject({ ended_at: expect.any(String), last_bitrate_kbps: 4000 });

  expect(await endIngestSession(client, "session-a", "node-a", 0)).toEqual({ user_id: "u1", endedNow: false });
  expect(sessions[0]).toEqual(ended);
});

test("endIngestSession answers another node's session like a missing one and leaves it open", async () => {
  expect(await endIngestSession(client, "session-b", "node-a", 0)).toBeNull();
  expect(sessions[1]).toMatchObject({ ended_at: null, last_bitrate_kbps: null });

  // Also once that session has ended.
  sessions[1]!.ended_at = "2026-01-01T00:00:00Z";
  expect(await endIngestSession(client, "session-b", "node-a", 0)).toBeNull();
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
