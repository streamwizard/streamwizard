import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

/**
 * Drives handleStreamOffline with every collaborator mocked. The order of the
 * steps matters: the stream id is read and the event logged while the row still
 * says live, and polling stops only once the row is cleared.
 */

let steps: string[];
let failing: Set<string>;
let streamId: string | null;
let preferences: { sync_clips_on_end: boolean };
let offlineArgs: unknown[];
let endedPosts: unknown[][];
let finalStates: unknown[][];

const step = (name: string) => {
  steps.push(name);
  if (failing.has(name)) throw new Error(`${name} failed`);
};

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => {
    steps.push(`report ${context}`);
  },
  userIdForBroadcaster: async () => null,
  resetBroadcasterUserIds: () => {},
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/logger", () => ({ streamEventsLogger: { logTwitchEvent: async () => step("log event") } }));
// Spread the real exports: bun shares module mocks across test files.
const realPosthog = await import("@repo/posthog/server");
mock.module("@repo/posthog/server", () => ({ ...realPosthog, trackServer: () => steps.push("track") }));
const realLiveStatus = await import("@repo/supabase/queries/stream/live-status");
mock.module("@repo/supabase/queries/stream/live-status", () => ({
  ...realLiveStatus,
  markBroadcasterOffline: async (_client: unknown, ...args: unknown[]) => {
    offlineArgs = args;
    step("clear live row");
    return true;
  },
}));
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({
  ...realVods,
  getCurrentStreamDetails: async () => {
    step("read stream id");
    return streamId;
  },
  getVodVideoIdByStreamId: async () => {
    step("read video id");
    return "v1";
  },
}));
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchIntegrationByBroadcasterId: async () => ({ data: { user_id: "u1" }, error: null }),
  getUserPreferencesByUserId: async () => preferences,
}));

let handleStreamOffline: typeof import("@/modules/eventsub/handlers/stream-offline").handleStreamOffline;
let wentOfflineSince: typeof import("@/modules/streams/offline-marker").wentOfflineSince;

beforeAll(async () => {
  const { viewerCountPoller } = await import("@/modules/streams/viewer-count-poller");
  spyOn(viewerCountPoller, "stopPolling").mockImplementation(() => step("stop polling"));
  spyOn(viewerCountPoller, "startPolling").mockImplementation(() => step("start polling"));
  spyOn(await import("@/lib/user-state"), "setStreamUserState").mockImplementation(async (...args) => {
    finalStates.push(args);
    step("clear user state");
  });
  spyOn(await import("@/modules/discord-live/posts"), "endGoLive").mockImplementation(async (...args) => {
    endedPosts.push(args);
    return "ended";
  });
  spyOn(await import("@/modules/discord-live/role"), "revokeLiveRole").mockImplementation(async () => {
    step("take live role");
    return "revoked";
  });
  spyOn(await import("@/modules/streams/clip-sync"), "syncTwitch").mockImplementation(async () => {
    step("sync clips");
    return { clipsCount: 1 };
  });

  ({ wentOfflineSince } = await import("@/modules/streams/offline-marker"));
  ({ handleStreamOffline } = await import("@/modules/eventsub/handlers/stream-offline"));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  steps = [];
  failing = new Set();
  streamId = "s1";
  preferences = { sync_clips_on_end: true };
  offlineArgs = [];
  endedPosts = [];
  finalStates = [];
});

const event = (broadcasterId = "b1") => ({
  broadcaster_user_id: broadcasterId,
  broadcaster_user_login: "streamer",
  broadcaster_user_name: "Streamer",
});
const twitchApi = {} as never;

const FULL_RUN = [
  "read stream id",
  "log event",
  "clear live row",
  "stop polling",
  "take live role",
  "clear user state",
  "read video id",
  "sync clips",
  "track",
];

describe("handleStreamOffline", () => {
  it("logs the event while the row says live, then clears it and finishes the stream", async () => {
    await handleStreamOffline(event(), twitchApi);
    expect(steps).toEqual(FULL_RUN);
  });

  it("uses one end time for the live row, the Discord post and the user state", async () => {
    await handleStreamOffline(event(), twitchApi);

    const [broadcasterId, endedAt] = offlineArgs as [string, Date];
    expect(broadcasterId).toBe("b1");
    expect(Date.now() - endedAt.getTime()).toBeLessThan(5_000);
    expect(endedPosts).toEqual([["b1", endedAt.toISOString()]]);
    expect(finalStates).toEqual([["b1", null, endedAt]]);
  });

  it("clears the row when the event can't be logged", async () => {
    failing.add("log event");
    await handleStreamOffline(event(), twitchApi);
    expect(steps.filter((name) => !name.startsWith("report"))).toEqual(FULL_RUN);
    expect(steps).toContain("report eventsub.stream-offline.log-event");
  });

  it("leaves the poller running to clear the row when that write fails, and still does the rest", async () => {
    failing.add("clear live row");
    await handleStreamOffline(event(), twitchApi);

    expect(steps).toContain("report eventsub.stream-offline.live-status");
    expect(steps).not.toContain("stop polling");
    expect(steps).toContain("start polling");
    expect(steps).toContain("clear user state");
    expect(steps).toContain("sync clips");
  });

  it("syncs clips when the archive video can't be read", async () => {
    failing.add("read video id");
    await handleStreamOffline(event(), twitchApi);
    expect(steps).toContain("report eventsub.stream-offline.video-id");
    expect(steps).toContain("sync clips");
  });

  it("skips the clip sync for a user who turned it off", async () => {
    preferences = { sync_clips_on_end: false };
    await handleStreamOffline(event(), twitchApi);
    expect(steps).not.toContain("sync clips");
  });

  it("tells a waiting stream.online at once, before anything is read", () => {
    const since = Date.now();
    const running = handleStreamOffline(event("b-race"), twitchApi);
    expect(wentOfflineSince("b-race", since)).toBe(true);
    return running;
  });
});
