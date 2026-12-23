import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";

type LiveRow = { stream_id: string | null; stream_started_at: string | null };
let live: { data: LiveRow | null; error: Error | null };
let inserted: Record<string, unknown>[] = [];

mock.module("@repo/supabase", () => ({ supabase: {} }));
const realQueries = await import("@repo/supabase/queries/stream/events");
mock.module("@repo/supabase/queries/stream/events", () => ({
  ...realQueries,
  selectLiveStream: async () => live,
  insertStreamEvent: async (_client: unknown, event: Record<string, unknown>) => {
    inserted.push(event);
    return { data: null, error: null };
  },
}));

const { streamEventsLogger } = await import("./eventLogger");

const follow = {
  broadcaster_id: "1",
  event_type: "channel.follow" as const,
  event_data: { user_id: "42", user_login: "viewer", user_name: "Viewer" },
  metadata: {},
};
const sceneSwitch = { broadcaster_id: "1", event_type: "obs.scene_switch", event_data: { to_scene: "BRB" } };

beforeEach(() => {
  setSystemTime(new Date("2026-12-01T20:01:30.500Z"));
  live = { data: { stream_id: "s1", stream_started_at: "2026-12-01T20:00:00Z" }, error: null };
  inserted = [];
});
afterAll(() => {
  setSystemTime();
});

describe("streamEventsLogger", () => {
  test("stamps an event with the live stream and the seconds since it started", async () => {
    await streamEventsLogger.logTwitchEvent(follow);
    expect(await streamEventsLogger.logStreamwizardEvent(sceneSwitch)).toBe(true);
    expect(inserted).toMatchObject([
      { event_type: "channel.follow", provider: "twitch", stream_id: "s1", offset_seconds: 90 },
      { event_type: "obs.scene_switch", provider: "streamwizard", stream_id: "s1", offset_seconds: 90 },
    ]);
  });

  test("stores nothing while the broadcaster is offline", async () => {
    live = { data: null, error: null };
    expect(await streamEventsLogger.logTwitchEvent(follow)).toBeNull();
    expect(await streamEventsLogger.logStreamwizardEvent(sceneSwitch)).toBe(false);
    expect(inserted).toEqual([]);
  });

  test("stores nothing for a live row without a start time", async () => {
    live = { data: { stream_id: "s1", stream_started_at: null }, error: null };
    expect(await streamEventsLogger.logTwitchEvent(follow)).toBeNull();
    expect(inserted).toEqual([]);
  });

  test("throws when the live status can't be read, so the caller can report the lost event", async () => {
    live = { data: null, error: new Error("upstream timeout") };
    await expect(streamEventsLogger.logTwitchEvent(follow)).rejects.toThrow("upstream timeout");
    await expect(streamEventsLogger.logStreamwizardEvent(sceneSwitch)).rejects.toThrow("upstream timeout");
    expect(inserted).toEqual([]);
  });
});
