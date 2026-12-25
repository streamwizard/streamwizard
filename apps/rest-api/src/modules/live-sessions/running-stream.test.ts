import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as userSessions from "@repo/supabase/queries/ingest/user-sessions";
import * as liveStatus from "@repo/supabase/queries/stream/live-status";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { mayBeLiveFromCloudObs, streamIsRunning } = await import("./running-stream");

const USER = "0e0e0000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-24T20:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);

const broadcast = spyOn(liveStatus, "getLiveStreamOfUser");
const sessionSince = spyOn(userSessions, "hasIngestSessionSince");
/** When the account's last ingest session ended, null for one that is open. */
const lastSession = (endedAt: Date | null) =>
  sessionSince.mockImplementation(async (_client, userId, since) => userId === USER && (endedAt === null || endedAt > since));

beforeEach(() => {
  setSystemTime(new Date(NOW));
  broadcast.mockReset().mockResolvedValue(null);
  sessionSince.mockReset().mockResolvedValue(false);
});
afterEach(() => void setSystemTime());

describe("streamIsRunning", () => {
  test("while a session is open", async () => {
    lastSession(null);
    expect(await streamIsRunning(USER)).toBe(true);
    expect(await streamIsRunning("someone-else")).toBe(false);
  });

  test("for 5 minutes after the last one ended", async () => {
    lastSession(minutesAgo(4));
    expect(await streamIsRunning(USER)).toBe(true);
    lastSession(minutesAgo(5));
    expect(await streamIsRunning(USER)).toBe(false);
  });

  test("while the channel is live, for a session of that broadcast", async () => {
    broadcast.mockResolvedValue({ startedAt: minutesAgo(120) });
    lastSession(minutesAgo(40));
    expect(await streamIsRunning(USER)).toBe(true);
    lastSession(minutesAgo(121));
    expect(await streamIsRunning(USER)).toBe(false);
  });

  test("a broadcast that only just started, or without a known start, still gives the 5 minutes", async () => {
    lastSession(minutesAgo(4));
    for (const startedAt of [minutesAgo(1), null]) {
      broadcast.mockResolvedValue({ startedAt });
      expect(await streamIsRunning(USER)).toBe(true);
    }
  });
});

describe("mayBeLiveFromCloudObs", () => {
  test("while the channel is live, also without anything coming in", async () => {
    broadcast.mockResolvedValue({ startedAt: minutesAgo(10) });
    expect(await mayBeLiveFromCloudObs(USER)).toBe(true);
  });

  test("while a stream comes in, also when the channel isn't live", async () => {
    lastSession(null);
    expect(await mayBeLiveFromCloudObs(USER)).toBe(true);
  });

  test("not otherwise", async () => {
    expect(await mayBeLiveFromCloudObs(USER)).toBe(false);
  });
});

test.each([
  ["broadcast", broadcast],
  ["session", sessionSince],
])("a %s that can't be read throws, it is never 'not live'", async (_what, read) => {
  read.mockRejectedValue(new Error("database down"));
  await expect(streamIsRunning(USER)).rejects.toThrow("database down");
  await expect(mayBeLiveFromCloudObs(USER)).rejects.toThrow("database down");
});
