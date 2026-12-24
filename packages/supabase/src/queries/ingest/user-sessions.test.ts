import { describe, expect, test } from "bun:test";
import { createAnsweringClient, createTestClient, type TestRow } from "../../lib/test-client";
import {
  hasIngestSessionSince,
  ingestKeyHasOpenSession,
  listOpenIngestSessionIdsForUser,
  listRecentIngestSessions,
} from "./user-sessions";

describe("ingestKeyHasOpenSession", () => {
  const NOW = Date.parse("2026-12-08T12:00:00Z");
  const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
  const session = (overrides: TestRow = {}): TestRow => ({
    id: "s1",
    key_id: "key-1",
    user_id: "u1",
    started_at: minutesAgo(600),
    ended_at: null,
    ...overrides,
  });
  const liveSession = (overrides: TestRow = {}): TestRow => ({
    id: "l1",
    key_id: "key-1",
    user_id: "u1",
    created_at: minutesAgo(1),
    expires_at: minutesAgo(-60),
    ended_at: null,
    revoked_at: null,
    ...overrides,
  });
  const open = (sessions: TestRow[], stats: TestRow[] = [], live: TestRow[] = []) =>
    ingestKeyHasOpenSession(
      createTestClient({ ingest_sessions: sessions, ingest_session_stats: stats, live_sessions: live }),
      "key-1",
      "u1",
      NOW,
    );

  test("a long stream that still sends stats is open", async () => {
    expect(await open([session()], [{ session_id: "s1", recorded_at: minutesAgo(1) }])).toBe(true);
  });

  test("a session that just started is open before its first stats", async () => {
    expect(await open([session({ started_at: minutesAgo(1) })])).toBe(true);
  });

  test("an open session that went quiet (its node stopped) is not", async () => {
    expect(await open([session()], [{ session_id: "s1", recorded_at: minutesAgo(30) }])).toBe(false);
  });

  test("a Live session the phone just opened is open before media arrives", async () => {
    expect(await open([], [], [liveSession()])).toBe(true);
  });

  test("an old, ended, revoked or expired Live session alone is not", async () => {
    expect(await open([], [], [liveSession({ created_at: minutesAgo(30) })])).toBe(false);
    expect(await open([], [], [liveSession({ ended_at: minutesAgo(1) })])).toBe(false);
    expect(await open([], [], [liveSession({ revoked_at: minutesAgo(1) })])).toBe(false);
    expect(await open([], [], [liveSession({ expires_at: minutesAgo(1) })])).toBe(false);
  });

  test("a database without Live sessions has none, any other failure is thrown", async () => {
    const answered = (code: string) =>
      ingestKeyHasOpenSession(createAnsweringClient([{ data: [] }, { error: { code } }]).client, "key-1", "u1", NOW);
    expect(await answered("PGRST205")).toBe(false);
    expect(await answered("42P01")).toBe(false);
    await expect(answered("57014")).rejects.toMatchObject({ code: "57014" });
  });

  test("ended sessions, other keys' and other users' sessions don't count", async () => {
    const stats = [{ session_id: "s1", recorded_at: minutesAgo(1) }];
    expect(await open([session({ ended_at: minutesAgo(2) })], stats)).toBe(false);
    expect(await open([session({ user_id: "u2" })], stats, [liveSession({ user_id: "u2" })])).toBe(false);
    expect(await open([session({ key_id: "key-2" })], stats, [liveSession({ key_id: "key-2" })])).toBe(false);
  });
});

describe("hasIngestSessionSince", () => {
  const since = new Date("2026-12-08T12:00:00Z");
  const has = (...sessions: TestRow[]) => hasIngestSessionSince(createTestClient({ ingest_sessions: sessions }), "u1", since);

  test("an open session, or one that ended later", async () => {
    expect(await has({ user_id: "u1", ended_at: null })).toBe(true);
    expect(await has({ user_id: "u1", ended_at: "2026-12-08T12:00:01Z" })).toBe(true);
  });

  test("not one that ended before, nor another user's", async () => {
    expect(await has({ user_id: "u1", ended_at: "2026-12-08T12:00:00Z" }, { user_id: "u2", ended_at: null })).toBe(false);
  });
});

describe("listRecentIngestSessions", () => {
  test("only that user's SRT and SRTLA sessions, at most `limit`", async () => {
    const client = createTestClient({
      ingest_sessions: [
        { id: "a", user_id: "u1", protocol: "srt" },
        { id: "b", user_id: "u1", protocol: "swl" },
        { id: "c", user_id: "u2", protocol: "srtla" },
        { id: "d", user_id: "u1", protocol: "srtla" },
        { id: "e", user_id: "u1", protocol: "srt" },
      ],
    });
    expect((await listRecentIngestSessions(client, "u1", 2)).map((s) => s.id)).toEqual(["a", "d"]);
  });

  test("newest first, without the sender's address", async () => {
    const { client, requests } = createAnsweringClient([{ data: [] }]);
    await listRecentIngestSessions(client, "u1", 5);
    expect(requests[0]!.params.order).toBe("started_at.desc");
    expect(requests[0]!.params.select).not.toContain("remote_ip");
  });
});

test("listOpenIngestSessionIdsForUser: only that user's open sessions", async () => {
  const client = createTestClient({
    ingest_sessions: [
      { id: "open", user_id: "u1", ended_at: null },
      { id: "ended", user_id: "u1", ended_at: "2026-12-08T12:00:00Z" },
      { id: "other", user_id: "u2", ended_at: null },
    ],
  });
  expect(await listOpenIngestSessionIdsForUser(client, "u1")).toEqual(["open"]);
});
