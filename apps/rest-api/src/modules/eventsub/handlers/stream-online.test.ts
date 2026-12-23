import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

/**
 * Drives handleStreamOnline with every collaborator mocked. The cases pin
 * down two things: a missing archive video is not a failure (the stream row,
 * live status and poller all happen without it), and an empty Helix answer is
 * retried before the handler gives up.
 */

type Stream = { id: string; user_id: string; user_name: string; started_at: string; title: string; game_id: string; game_name: string };

const stream: Stream = {
  id: "s1",
  user_id: "b1",
  user_name: "Streamer",
  started_at: "2026-09-20T10:00:00.000Z",
  title: "Title",
  game_id: "g",
  game_name: "Game",
};

let streamResults: (Stream | undefined)[];
let lookups: number;
let offlineDuringLookup: number | null;
let offline: boolean;
let lookupResult: string | null;
let vodUpserts: Record<string, unknown>[];
let videoIdWrites: [string, string][];
let liveStatusUpserts: Record<string, unknown>[];
let pollerStarts: unknown[][];
let failures: unknown[][];
let reported: string[];
let livePosts: unknown[];
let vodWriteFails: boolean;
let workflowStarts: unknown[];
let pending: Map<string, unknown>;
let keepFails: boolean;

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
    if (vodWriteFails) throw new Error("vods write failed");
    vodUpserts.push(row);
  },
  setVodVideoId: async (_client: unknown, streamId: string, videoId: string) => {
    videoIdWrites.push([streamId, videoId]);
    return true;
  },
}));
mock.module("@repo/supabase/queries/stream/live-status", () => ({
  getLiveBroadcasters: async () => [],
  upsertBroadcasterLiveStatus: async (_client: unknown, row: Record<string, unknown>) => {
    liveStatusUpserts.push(row);
  },
  keepPendingOnline: async (_client: unknown, broadcaster: { id: string }, kept: unknown) => {
    if (keepFails) throw new Error("live status write failed");
    pending.set(broadcaster.id, kept);
  },
  takePendingOnline: async (_client: unknown, broadcasterId: string, streamId: string) => {
    const mine = (pending.get(broadcasterId) as { id: string } | undefined)?.id === streamId;
    return mine && pending.delete(broadcasterId);
  },
  listPendingOnline: async () => [...pending.values()],
  dropPendingOnline: async (_client: unknown, broadcasterId: string) => void pending.delete(broadcasterId),
}));
const realBroadcasterError = await import("@repo/supabase/queries/users/broadcaster-error");
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  ...realBroadcasterError,
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => void reported.push(context),
}));
mock.module("@repo/logger", () => ({
  streamEventsLogger: { logTwitchEvent: async () => {} },
}));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("@/lib/user-state", () => ({ setStreamUserState: async () => {} }));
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
  streamWentLive: async (started: unknown) => {
    workflowStarts.push(started);
  },
  streamWentOffline: async () => {},
}));
mock.module("@/modules/streams/offline-marker", () => ({
  markStreamOffline: () => {},
  wentOfflineSince: () => offline,
}));

let handleStreamOnline: typeof import("@/modules/eventsub/handlers/stream-online").handleStreamOnline;

beforeAll(async () => {
  // Spies, not mock.module: these modules have test files of their own, which
  // need the real ones back when they run after this file.
  const { viewerCountPoller } = await import("@/modules/streams/viewer-count-poller");
  spyOn(viewerCountPoller, "startPolling").mockImplementation((...args) => {
    pollerStarts.push(args);
  });
  spyOn(await import("@/modules/discord-live/target"), "resolveLiveTarget").mockResolvedValue(null);
  spyOn(await import("@/modules/discord-live/role"), "grantLiveRole").mockResolvedValue("skipped");
  spyOn(await import("@/modules/discord-live/posts"), "postGoLive").mockImplementation(async (posted) => {
    livePosts.push(posted);
    return "posted";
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
  pollerStarts = [];
  failures = [];
  reported = [];
  livePosts = [];
  vodWriteFails = false;
  workflowStarts = [];
  pending = new Map();
  keepFails = false;
});

// Each lookup takes the next queued answer; the last one repeats.
const twitchApi = () =>
  ({
    streams: {
      getStream: async () => {
        lookups++;
        if (lookups === offlineDuringLookup) offline = true;
        return streamResults[Math.min(lookups, streamResults.length) - 1];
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

describe("handleStreamOnline", () => {
  it("tracks the stream without an archive video", async () => {
    await handleStreamOnline(event, twitchApi());

    expect(vodUpserts).toEqual([{ broadcaster_id: "b1", stream_id: "s1", started_at: stream.started_at }]);
    expect(videoIdWrites).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(livePosts).toEqual([stream]);
    expect(pollerStarts).toEqual([["b1", "s1", null]]);
    expect(failures).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("starts the go-live workflows once, also when a later write fails", async () => {
    await handleStreamOnline(event, twitchApi());
    expect(workflowStarts).toEqual([stream]);

    vodWriteFails = true;
    await expect(handleStreamOnline(event, twitchApi())).rejects.toThrow("vods write failed");
    expect(workflowStarts).toEqual([stream, stream]);
  });

  it("starts no go-live workflows when the stream already ended or was never listed", async () => {
    offlineDuringLookup = 1;
    await handleStreamOnline(event, twitchApi(), noWait);
    offline = false;
    offlineDuringLookup = null;
    streamResults = [undefined];
    await handleStreamOnline(event, twitchApi(), noWait);
    expect(workflowStarts).toEqual([]);
  });

  it("attaches the archive video when Twitch already lists it", async () => {
    lookupResult = "v1";
    await handleStreamOnline(event, twitchApi());

    expect(vodUpserts).toHaveLength(1);
    expect(videoIdWrites).toEqual([["s1", "v1"]]);
    expect(pollerStarts).toEqual([["b1", "s1", "v1"]]);
  });

  it("retries until Twitch lists the stream", async () => {
    streamResults = [undefined, undefined, stream];
    await handleStreamOnline(event, twitchApi(), noWait);

    expect(lookups).toBe(3);
    expect(vodUpserts).toHaveLength(1);
    expect(liveStatusUpserts).toHaveLength(1);
    expect(pollerStarts).toEqual([["b1", "s1", null]]);
    expect(failures).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("gives up when Twitch never lists the stream", async () => {
    streamResults = [undefined];
    await handleStreamOnline(event, twitchApi(), noWait);

    expect(lookups).toBe(noWait.length + 1);
    expect(vodUpserts).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(0);
    expect(pollerStarts).toHaveLength(0);
    expect(failures).toEqual([["b1", "stream_not_found", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
    expect(reported).toEqual(["eventsub.stream-online"]);
  });

  it("does not take a different stream for this one", async () => {
    streamResults = [{ ...stream, id: "older" }];
    await handleStreamOnline(event, twitchApi(), noWait);

    expect(vodUpserts).toHaveLength(0);
    expect(failures).toEqual([["b1", "stream_not_found", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
  });

  it("backs off without Sentry when the stream goes offline while waiting", async () => {
    streamResults = [undefined];
    offlineDuringLookup = 2;
    await handleStreamOnline(event, twitchApi(), noWait);

    expect(lookups).toBe(2);
    expect(vodUpserts).toHaveLength(0);
    expect(liveStatusUpserts).toHaveLength(0);
    expect(pollerStarts).toHaveLength(0);
    expect(failures).toEqual([["b1", "ended_before_tracked", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
    expect(reported).toHaveLength(0);
  });

  it("does not mark the channel live when offline beat a late Helix answer", async () => {
    streamResults = [undefined, stream];
    offlineDuringLookup = 2;
    await handleStreamOnline(event, twitchApi(), noWait);

    expect(liveStatusUpserts).toHaveLength(0);
    expect(pollerStarts).toHaveLength(0);
    expect(failures).toEqual([["b1", "ended_before_tracked", "s1", 0]]);
    expect(livePosts).toHaveLength(0);
  });

  it("keeps the event while Twitch doesn't list the stream yet, and only then", async () => {
    streamResults = [undefined];
    const api = twitchApi() as unknown as { streams: { getStream(): Promise<Stream | undefined> } };
    const during: unknown[] = [];
    const getStream = api.streams.getStream;
    api.streams.getStream = async () => {
      during.push(pending.get("b1"));
      return getStream();
    };
    await handleStreamOnline(event, api as never, noWait);
    expect(during).toEqual(Array(noWait.length + 1).fill(event));
    expect(pending.size).toBe(0);
  });

  it("handles a stream once when the old and the new process both have it", async () => {
    await Promise.all([handleStreamOnline(event, twitchApi(), noWait), handleStreamOnline(event, twitchApi(), noWait)]);
    expect(workflowStarts).toEqual([stream]);
    expect(livePosts).toEqual([stream]);
  });

  it("picks up a stream from before a restart", async () => {
    const { resumePendingOnline } = await import("@/modules/eventsub/resume-online");
    pending.set("b1", event);
    await resumePendingOnline((kept) => handleStreamOnline(kept, twitchApi(), noWait));
    expect(workflowStarts).toEqual([stream]);
    expect(pending.size).toBe(0);

    // One that ended meanwhile was dropped, or Twitch no longer lists it.
    pending.set("b1", event);
    streamResults = [undefined];
    await resumePendingOnline((kept) => handleStreamOnline(kept, twitchApi(), noWait));
    expect(workflowStarts).toEqual([stream]);
  });

  it("goes on when the event can't be kept", async () => {
    keepFails = true;
    await handleStreamOnline(event, twitchApi());
    expect(workflowStarts).toEqual([stream]);
    expect(reported).toEqual(["pending-online.keep"]);
  });
});
