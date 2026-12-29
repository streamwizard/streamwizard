import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

/**
 * Drives handleStreamOffline with every collaborator mocked. The order of the
 * steps matters: the stream id is read and the event logged while the row still
 * says live, and watching stops only once the row is cleared.
 */

let steps: string[];
let failing: Set<string>;
/** The live row; null when the channel isn't live. */
let live: { streamId: string; startedAt: Date } | null;
/** What clearing the row answers: false when it moved on already. */
let cleared: boolean;
let watching: boolean;
let watcherCalls: unknown[][];
let preferences: { sync_clips_on_end: boolean };
let offlineArgs: unknown[];
let endedPosts: unknown[][];
/** What the Discord servers of streamers heard. */
let serverEnds: unknown[];
let finalStates: unknown[][];
let droppedOnline: unknown[][];
let workflowStarts: unknown[][];

const step = (name: string) => {
  steps.push(name);
  if (failing.has(name)) throw new Error(`${name} failed`);
};

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    steps.push(`report ${context}`);
  },
}));
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: () => {},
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
  getLiveStream: async () => {
    step("read live row");
    return live;
  },
  markBroadcasterOffline: async (_client: unknown, ...args: unknown[]) => {
    offlineArgs = args;
    step("clear live row");
    return cleared;
  },
  dropPendingOnline: async (_client: unknown, ...args: unknown[]) => {
    droppedOnline.push(args);
  },
}));
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({
  ...realVods,
  getVodVideoIdByStreamId: async () => {
    step("read video id");
    return "v1";
  },
}));
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getUserPreferencesByUserId: async () => preferences,
}));

mock.module("@/modules/workflows/intake", () => ({
  workflowIntake: null,
  streamWentLive: async () => {},
  streamWentOffline: async (...args: unknown[]) => void workflowStarts.push(args),
}));

let handleStreamOffline: typeof import("@/modules/eventsub/handlers/stream-offline").handleStreamOffline;
let wentOfflineSince: typeof import("@/modules/streams/offline-marker").wentOfflineSince;

beforeAll(async () => {
  const { liveStreamWatcher } = await import("@/modules/streams/live-stream-watcher");
  spyOn(liveStreamWatcher, "unwatch").mockImplementation((...args) => {
    watcherCalls.push(args);
    step("stop watching");
  });
  spyOn(liveStreamWatcher, "watch").mockImplementation((...args) => {
    watcherCalls.push(args);
    step("start watching");
  });
  spyOn(liveStreamWatcher, "isWatching").mockImplementation(() => watching);
  spyOn(await import("@/lib/user-state"), "setStreamUserState").mockImplementation(async (...args) => {
    finalStates.push(args);
    step("clear user state");
  });
  spyOn(await import("@/modules/discord-live/posts"), "endGoLive").mockImplementation(async (...args) => {
    endedPosts.push(args);
    return "ended";
  });
  spyOn(await import("@/modules/discord-servers/stream-events"), "discordServersOnStreamEnd").mockImplementation((ended) => {
    serverEnds.push(ended);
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
  live = { streamId: "s1", startedAt: new Date("2026-09-20T10:00:00.000Z") };
  cleared = true;
  watching = true;
  watcherCalls = [];
  preferences = { sync_clips_on_end: true };
  offlineArgs = [];
  endedPosts = [];
  serverEnds = [];
  finalStates = [];
  droppedOnline = [];
  workflowStarts = [];
});

const event = (broadcasterId = "b1") => ({
  broadcaster_user_id: broadcasterId,
  broadcaster_user_login: "streamer",
  broadcaster_user_name: "Streamer",
});
const twitchApi = {} as never;
const happenedBy = new Date("2026-09-20T12:00:00.000Z");
const context = { twitchApi, userId: "u1", happenedBy };
const noWait = [0, 0];

const FULL_RUN = [
  "read live row",
  "log event",
  "clear live row",
  "stop watching",
  "take live role",
  "clear user state",
  "read video id",
  "sync clips",
  "track",
];

describe("handleStreamOffline", () => {
  it("logs the event while the row says live, then clears it and finishes the stream", async () => {
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toEqual(FULL_RUN);
  });

  it("starts the go-offline workflows once, and drops a go-live kept from before the end", async () => {
    await handleStreamOffline(event(), context, noWait);
    expect(workflowStarts).toEqual([["u1", "b1", "s1", happenedBy]]);
    expect(droppedOnline).toEqual([["b1", happenedBy]]);
  });

  it("starts no go-offline workflows when the watcher already ended the stream or a newer one is live", async () => {
    cleared = false;
    await handleStreamOffline(event(), context, noWait);
    live = { streamId: "s2", startedAt: new Date("2026-09-20T12:30:00.000Z") };
    await handleStreamOffline(event(), context, noWait);
    expect(workflowStarts).toEqual([]);
  });

  it("uses one end time for the live row, the Discord posts and the user state", async () => {
    await handleStreamOffline(event(), context, noWait);

    expect(offlineArgs).toEqual(["b1", happenedBy, "s1"]);
    expect(watcherCalls).toEqual([["b1", "s1"]]);
    expect(endedPosts).toEqual([["b1", happenedBy.toISOString()]]);
    expect(serverEnds).toEqual([{ broadcasterId: "b1", userId: "u1", streamId: "s1", endedAt: happenedBy }]);
    expect(finalStates).toEqual([["u1", null, happenedBy]]);
  });

  it("clears the row when the event can't be logged", async () => {
    failing.add("log event");
    await handleStreamOffline(event(), context, noWait);
    expect(steps.filter((name) => !name.startsWith("report"))).toEqual(FULL_RUN);
    expect(steps).toContain("report eventsub.stream-offline.log-event");
  });

  it("leaves the watcher running to clear the row when that write fails, and still does the rest", async () => {
    failing.add("clear live row");
    await handleStreamOffline(event(), context, noWait);

    expect(steps).toContain("report eventsub.stream-offline.live-status");
    expect(steps).not.toContain("stop watching");
    expect(steps).not.toContain("start watching");
    expect(steps).toContain("clear user state");
    expect(steps).toContain("sync clips");
  });

  it("starts a watcher to clear the row when that write fails and none is running", async () => {
    failing.add("clear live row");
    watching = false;
    await handleStreamOffline(event(), context, noWait);
    expect(watcherCalls).toEqual([[{ broadcasterId: "b1", userId: "u1", streamId: "s1" }]]);
    expect(steps).toContain("start watching");
  });

  it("leaves a stream alone that started after the event", async () => {
    live = { streamId: "s2", startedAt: new Date("2026-09-20T12:04:00.000Z") };
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toEqual(["read live row"]);
  });

  it("leaves the rest to the watcher when that cleared the row first", async () => {
    cleared = false;
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toEqual(["read live row", "log event", "clear live row"]);
  });

  it("leaves the end to the watcher when the live row can't be read", async () => {
    failing.add("read live row");
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toContain("report eventsub.stream-offline.live-row");
    expect(steps).not.toContain("clear live row");
    expect(steps).not.toContain("clear user state");
  });

  it("still ends the post and syncs clips for a stream that was never tracked", async () => {
    live = null;
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toEqual(["read live row", "log event", "take live role", "clear user state", "sync clips", "track"]);
  });

  it("syncs clips when the archive video can't be read", async () => {
    failing.add("read video id");
    await handleStreamOffline(event(), context, noWait);
    expect(steps).toContain("report eventsub.stream-offline.video-id");
    expect(steps).toContain("sync clips");
  });

  it("skips the clip sync for a user who turned it off", async () => {
    preferences = { sync_clips_on_end: false };
    await handleStreamOffline(event(), context, noWait);
    expect(steps).not.toContain("sync clips");
  });

  it("tells a waiting stream.online at once, before anything is read", () => {
    const running = handleStreamOffline(event("b-race"), context, noWait);
    expect(wentOfflineSince("b-race", new Date("2026-09-20T11:59:00.000Z"))).toBe(true);
    // A stream.online that came after this event is about the next stream.
    expect(wentOfflineSince("b-race", new Date("2026-09-20T12:01:00.000Z"))).toBe(false);
    return running;
  });

  it("hands what nobody waits for to the background work, so a shutdown does", async () => {
    const { backgroundWork } = await import("@/lib/background-work");
    const run = spyOn(backgroundWork, "run");
    await handleStreamOffline(event(), context, noWait);
    expect(run.mock.calls.map(([name]) => name)).toEqual([
      "eventsub.stream-offline.discord-live",
      "eventsub.stream-offline.discord-live-role",
      "eventsub.stream-offline.workflows",
    ]);
    run.mockRestore();
  });
});
