import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

/**
 * Drives handleStreamOnline with every collaborator mocked. The cases pin
 * down three things: a missing archive video is not a failure (the stream row,
 * live status and watcher all happen without it), an empty or failed Helix
 * answer is retried before the handler gives up, and one failed write never
 * costs the rest of the stream's tracking.
 */

type Stream = { id: string; user_id: string; user_login: string; user_name: string; started_at: string; title: string; game_id: string; game_name: string };

const stream: Stream = {
  id: "s1",
  user_id: "b1",
  user_login: "streamer",
  user_name: "Streamer",
  started_at: "2026-09-20T10:00:00.000Z",
  title: "Title",
  game_id: "g",
  game_name: "Game",
};

let streamResults: (Stream | Error | undefined)[];
let lookups: number;
let offlineDuringLookup: number | null;
let offline: boolean;
let lookupResult: string | null;
let vodUpserts: Record<string, unknown>[];
let videoIdWrites: [string, string][];
let liveStatusUpserts: Record<string, unknown>[];
let watched: unknown[];
let failures: unknown[][];
let reported: string[];
let livePosts: unknown[];
/** What the Discord servers of streamers heard. */
let serverStarts: unknown[];
let workflowStarts: unknown[];
let pending: Map<string, unknown>;
/** When the kept events came in. */
let pendingAt: number;
let keepFails: boolean;
/** Writes that fail, by name: how many times each still throws. */
let failing: Record<string, number>;
let offlineDuringVodUpsert: boolean;
let offlineDuringLiveWrite: boolean;
let offlineSince: Date[];
let userStates: unknown[];
let cleared: unknown[][];

const maybeFail = (name: string) => {
  if (!failing[name]) return;
  failing[name]--;
  throw new Error(`${name} failed`);
};

mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({
  ...realVods,
  upsertVod: async (_client: unknown, row: Record<string, unknown>) => {
    maybeFail("upsertVod");
    if (offlineDuringVodUpsert) offline = true;
    vodUpserts.push(row);
  },
  setVodVideoId: async (_client: unknown, streamId: string, videoId: string) => {
    maybeFail("setVodVideoId");
    videoIdWrites.push([streamId, videoId]);
    return true;
  },
}));
const realLiveStatus = await import("@repo/supabase/queries/stream/live-status");
mock.module("@repo/supabase/queries/stream/live-status", () => ({
  ...realLiveStatus,
  getLiveBroadcasters: async () => [],
  upsertBroadcasterLiveStatus: async (_client: unknown, row: Record<string, unknown>) => {
    maybeFail("upsertBroadcasterLiveStatus");
    liveStatusUpserts.push(row);
    if (offlineDuringLiveWrite) offline = true;
  },
  markBroadcasterOffline: async (_client: unknown, broadcasterId: string, _endedAt: Date, streamId: string) => {
    maybeFail("markBroadcasterOffline");
    cleared.push([broadcasterId, streamId]);
    return true;
  },
  keepPendingOnline: async (_client: unknown, broadcaster: { id: string }, kept: unknown) => {
    if (keepFails) throw new Error("live status write failed");
    pending.set(broadcaster.id, kept);
    pendingAt = Date.now();
  },
  takePendingOnline: async (_client: unknown, broadcasterId: string, streamId: string) => {
    const mine = (pending.get(broadcasterId) as { id: string } | undefined)?.id === streamId;
    return mine && pending.delete(broadcasterId);
  },
  listPendingOnline: async (_client: unknown, since: Date, before?: Date) =>
    pendingAt < since.getTime() || (before && pendingAt >= before.getTime()) ? [] : [...pending.values()].map((kept) => ({ event: kept, userId: "u1" })),
  dropPendingOnline: async (_client: unknown, broadcasterId: string) => void pending.delete(broadcasterId),
}));
const realBroadcasterError = await import("@repo/supabase/queries/users/broadcaster-error");
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  ...realBroadcasterError,
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => void reported.push(context),
}));
mock.module("@repo/logger", () => ({
  streamEventsLogger: { logTwitchEvent: async () => maybeFail("logTwitchEvent") },
}));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("@/lib/platform-events", () => ({
  logStreamOnlineFailed: async (...args: unknown[]) => {
    failures.push(args);
  },
}));
mock.module("@/modules/streams/stream-video", () => ({
  findVideoIdForStream: async () => lookupResult,
}));
mock.module("@/modules/workflows/intake", () => ({
  workflowIntake: null,
  streamWentLive: async (userId: string, started: unknown) => {
    workflowStarts.push([userId, started]);
  },
  streamWentOffline: async () => {},
}));

let handleStreamOnline: typeof import("@/modules/eventsub/handlers/stream-online").handleStreamOnline;

beforeAll(async () => {
  // Spies, not mock.module: these modules have test files of their own, which
  // need the real ones back when they run after this file.
  const { liveStreamWatcher } = await import("@/modules/streams/live-stream-watcher");
  spyOn(liveStreamWatcher, "watch").mockImplementation((started) => {
    watched.push(started);
  });
  spyOn(await import("@/modules/streams/offline-marker"), "wentOfflineSince").mockImplementation((_broadcasterId, since) => {
    offlineSince.push(since);
    return offline;
  });
  spyOn(await import("@/lib/user-state"), "setStreamUserState").mockImplementation(async (_broadcasterId, state) => {
    userStates.push(state);
  });
  spyOn(await import("@/modules/discord-live/target"), "resolveLiveTarget").mockResolvedValue(null);
  spyOn(await import("@/modules/discord-live/role"), "grantLiveRole").mockResolvedValue("skipped");
  spyOn(await import("@/modules/discord-live/posts"), "postGoLive").mockImplementation(async (posted) => {
    livePosts.push(posted);
    return "posted";
  });

  spyOn(await import("@/modules/discord-servers/stream-events"), "discordServersOnStreamStart").mockImplementation((started) => {
    serverStarts.push(started);
  });

  ({ handleStreamOnline } = await import("@/modules/eventsub/handlers/stream-online"));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  streamResults = [stream];
  lookups = 0;
  offlineDuringLookup = null;
  offline = false;
  lookupResult = null;
  vodUpserts = [];
  videoIdWrites = [];
  liveStatusUpserts = [];
  watched = [];
  failures = [];
  reported = [];
  livePosts = [];
  serverStarts = [];
  workflowStarts = [];
  pending = new Map();
  pendingAt = Date.now();
  keepFails = false;
  failing = {};
  offlineDuringVodUpsert = false;
  offlineDuringLiveWrite = false;
  offlineSince = [];
  userStates = [];
  cleared = [];
});

// Each lookup takes the next queued answer; the last one repeats.
const twitchApi = () =>
  ({
    streams: {
      getStreamWithAppToken: async () => {
        lookups++;
        if (lookups === offlineDuringLookup) offline = true;
        const result = streamResults[Math.min(lookups, streamResults.length) - 1];
        if (result instanceof Error) throw result;
        return result;
      },
    },
  }) as never;
const event = {
  id: "s1",
  type: "live",
  broadcaster_user_id: "b1",
  broadcaster_user_login: "streamer",
  broadcaster_user_name: "Streamer",
  started_at: stream.started_at,
} as never;
const noWait = [0, 0, 0, 0];
const happenedBy = new Date("2026-09-20T10:00:05.000Z");
const context = (api = twitchApi()) => ({ twitchApi: api, userId: "u1", happenedBy });

/** What the watcher is given for this stream. */
const live = (videoId: string | null) => ({ broadcasterId: "b1", userId: "u1", streamId: "s1", videoId });

describe("handleStreamOnline", () => {
  it("tracks the stream without an archive video", async () => {
    await handleStreamOnline(event, context());

    expect(vodUpserts).toEqual([{ broadcaster_id: "b1", stream_id: "s1", started_at: stream.started_at }]);
    expect(videoIdWrites).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(livePosts).toEqual([stream]);
    expect(serverStarts).toEqual([
      {
        ...{ broadcasterId: "b1", userId: "u1", login: "streamer", name: "Streamer", streamId: "s1", startedAt: new Date(stream.started_at) },
        ...{ title: "Title", categoryId: "g", category: "Game" },
      },
    ]);
    expect(watched).toEqual([live(null)]);
    expect(failures).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("starts the go-live workflows once, also when a later write fails", async () => {
    await handleStreamOnline(event, context());
    expect(workflowStarts).toEqual([["u1", stream]]);

    failing = { upsertVod: 1 };
    await expect(handleStreamOnline(event, context(), noWait, [])).rejects.toThrow("upsertVod failed");
    expect(workflowStarts).toEqual([["u1", stream], ["u1", stream]]);
  });

  it("starts no go-live workflows when the stream already ended or was never listed", async () => {
    offlineDuringLookup = 1;
    await handleStreamOnline(event, context(), noWait, noWait);
    offline = false;
    offlineDuringLookup = null;
    streamResults = [undefined];
    await handleStreamOnline(event, context(), noWait, noWait);
    expect(workflowStarts).toEqual([]);
  });

  it("attaches the archive video when Twitch already lists it", async () => {
    lookupResult = "v1";
    await handleStreamOnline(event, context());

    expect(vodUpserts).toHaveLength(1);
    expect(videoIdWrites).toEqual([["s1", "v1"]]);
    expect(watched).toEqual([live("v1")]);
  });

  it("retries until Twitch lists the stream", async () => {
    streamResults = [undefined, undefined, stream];
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(lookups).toBe(3);
    expect(vodUpserts).toHaveLength(1);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(watched).toEqual([live(null)]);
    expect(failures).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("retries a failed lookup like an empty one", async () => {
    streamResults = [new Error("Helix 503"), stream];
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(lookups).toBe(2);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(watched).toEqual([live(null)]);
    expect(failures).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("gives up on lookups that keep failing, with one report", async () => {
    streamResults = [new Error("Helix 503")];
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(lookups).toBe(noWait.length + 1);
    expect(liveStatusUpserts).toHaveLength(0);
    expect(failures).toEqual([["b1", "stream_not_found", "s1", 0]]);
    expect(reported).toEqual(["eventsub.stream-online"]);
  });

  it("clears the previous stream's end time", async () => {
    await handleStreamOnline(event, context());

    expect(liveStatusUpserts[0]).toMatchObject({ is_live: true, stream_id: "s1", stream_ended_at: null });
  });

  it("writes the stream row and the live status again when a write fails", async () => {
    failing = { upsertVod: 1, upsertBroadcasterLiveStatus: 2 };
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(vodUpserts).toHaveLength(1);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(watched).toHaveLength(1);
  });

  it.each(["setVodVideoId", "logTwitchEvent"])("tracks the stream when %s fails", async (step) => {
    lookupResult = "v1";
    failing = { [step]: 1 };
    await handleStreamOnline(event, context());

    expect(liveStatusUpserts).toHaveLength(1);
    // Without the video on the row, the watcher has to keep looking for it.
    expect(watched).toEqual([live(step === "setVodVideoId" ? null : "v1")]);
    expect(livePosts).toEqual([stream]);
  });

  it("does not mark the channel live when offline arrives while the stream row is written", async () => {
    offlineDuringVodUpsert = true;
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(liveStatusUpserts).toHaveLength(0);
    expect(watched).toHaveLength(0);
    expect(livePosts).toHaveLength(0);
    expect(serverStarts).toEqual([]);
    expect(failures).toEqual([["b1", "ended_before_tracked", "s1", 0]]);
  });

  it("clears its own writes when offline arrives while the live status is written", async () => {
    offlineDuringLiveWrite = true;
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(cleared).toEqual([["b1", "s1"]]);
    expect(userStates.at(-1)).toBeNull();
    expect(watched).toHaveLength(0);
    expect(livePosts).toHaveLength(0);
  });

  it("tries again when clearing its own writes fails", async () => {
    offlineDuringLiveWrite = true;
    failing = { markBroadcasterOffline: 2 };
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(cleared).toEqual([["b1", "s1"]]);
    expect(watched).toHaveLength(0);
  });

  it("starts the watcher to clear the live row when that keeps failing", async () => {
    offlineDuringLiveWrite = true;
    failing = { markBroadcasterOffline: 100 };
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(watched).toEqual([live(null)]);
    expect(livePosts).toHaveLength(0);
  });

  it("only backs off for an offline that is newer than this event", async () => {
    await handleStreamOnline(event, context());
    expect(offlineSince.every((since) => since === happenedBy)).toBe(true);
  });

  it("gives up when Twitch never lists the stream", async () => {
    streamResults = [undefined];
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(lookups).toBe(noWait.length + 1);
    expect(vodUpserts).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(0);
    expect(watched).toHaveLength(0);
    expect(failures).toEqual([["b1", "stream_not_found", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
    expect(reported).toEqual(["eventsub.stream-online"]);
  });

  it("does not take a different stream for this one", async () => {
    streamResults = [{ ...stream, id: "older" }];
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(vodUpserts).toHaveLength(0);
    expect(failures).toEqual([["b1", "stream_not_found", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
  });

  it("backs off without Sentry when the stream goes offline while waiting", async () => {
    streamResults = [undefined];
    offlineDuringLookup = 2;
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(lookups).toBe(2);
    expect(vodUpserts).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(0);
    expect(watched).toHaveLength(0);
    expect(failures).toEqual([["b1", "ended_before_tracked", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("does not mark the channel live when offline beat a late Helix answer", async () => {
    streamResults = [undefined, stream];
    offlineDuringLookup = 2;
    await handleStreamOnline(event, context(), noWait, noWait);

    expect(liveStatusUpserts).toHaveLength(0);
    expect(watched).toHaveLength(0);
    expect(failures).toEqual([["b1", "ended_before_tracked", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
  });

  it("keeps the event while Twitch doesn't list the stream yet, and only then", async () => {
    streamResults = [undefined];
    const api = twitchApi() as unknown as { streams: { getStreamWithAppToken(): Promise<Stream | undefined> } };
    const during: unknown[] = [];
    const getStream = api.streams.getStreamWithAppToken;
    api.streams.getStreamWithAppToken = async () => {
      during.push(pending.get("b1"));
      return getStream();
    };
    await handleStreamOnline(event, context(api as never), noWait, noWait);
    expect(during).toEqual(Array(noWait.length + 1).fill(event));
    expect(pending.size).toBe(0);
  });

  it("handles a stream once when the old and the new process both have it", async () => {
    await Promise.all([handleStreamOnline(event, context(), noWait, noWait), handleStreamOnline(event, context(), noWait, noWait)]);
    expect(workflowStarts).toEqual([["u1", stream]]);
    expect(livePosts).toEqual([stream]);
  });

  it("picks up a stream from before a restart", async () => {
    const { resumePendingOnline } = await import("@/modules/eventsub/resume-online");
    pending.set("b1", event);
    await resumePendingOnline((kept, { userId, happenedBy: since }) => handleStreamOnline(kept, { twitchApi: twitchApi(), userId, happenedBy: since }, noWait, noWait));
    expect(workflowStarts).toEqual([["u1", stream]]);
    expect(pending.size).toBe(0);

    // One that ended meanwhile was dropped, or Twitch no longer lists it.
    pending.set("b1", event);
    streamResults = [undefined];
    await resumePendingOnline((kept, { userId, happenedBy: since }) => handleStreamOnline(kept, { twitchApi: twitchApi(), userId, happenedBy: since }, noWait, noWait));
    expect(workflowStarts).toEqual([["u1", stream]]);
  });

  it("picks up what another process got and never finished, once", async () => {
    const { createPendingOnlineJob } = await import("@/modules/eventsub/resume-online");
    const job = createPendingOnlineJob((kept, { userId, happenedBy: since }) => handleStreamOnline(kept, { twitchApi: twitchApi(), userId, happenedBy: since }, noWait, noWait));
    pending.set("b1", event);

    // The one that got it can still be waiting for Twitch.
    pendingAt = Date.now() - 3 * 60_000;
    await job.run();
    expect(lookups).toBe(0);

    pendingAt = Date.now() - 5 * 60_000;
    await job.run();
    await job.run();
    expect(workflowStarts).toEqual([["u1", stream]]);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(watched).toEqual([live(null)]);
    expect(pending.size).toBe(0);
  });

  it("goes on when the event can't be kept", async () => {
    keepFails = true;
    await handleStreamOnline(event, context());
    expect(workflowStarts).toEqual([["u1", stream]]);
    expect(reported).toEqual(["pending-online.keep"]);
  });
});
