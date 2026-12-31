import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest, mock, setSystemTime, spyOn } from "bun:test";

/**
 * Drives the watcher through `tick()` directly; the 5-minute interval never
 * fires inside a test. Every collaborator is a mock with a small mutable
 * control surface below, reset before each case.
 */

type Stream = { id: string; started_at: string; viewer_count: number; game_id: string; game_name: string; title: string };
type Clip = { id: string; video_id: string | null };
type ClipPage = { data: Clip[]; pagination?: { cursor?: string } };

const BROADCASTER = "b1";
const STREAM_ID = "s1";
const STREAM_STARTED_AT = "2026-09-20T10:00:00.000Z";

const liveStream = (id = STREAM_ID): Stream => ({
  id,
  started_at: STREAM_STARTED_AT,
  viewer_count: 42,
  game_id: "g",
  game_name: "Game",
  title: "Title",
});

let streamResult: () => Promise<Stream | undefined>;
let clipPages: ClipPage[];
let clipCalls: Record<string, unknown>[];
let upserts: unknown[][];
let upsertFails: boolean;
let viewerInserts: unknown[];
let preferences: { sync_clips_on_end: boolean } | null;
let preferencesFail: boolean;
let preferencesGate: Promise<void> | null;
let liveRows: { broadcaster_id: string; stream_id: string; user_id: string }[];
let reported: string[];
let formatGate: Promise<void> | null;
/** What the vods row already holds; read on the resume path. */
let dbVideoId: string | null;
let videoIdWrites: [string, string][];
let lookupResult: () => Promise<string | null>;
let lookupCalls: number;
/** Order of side effects inside one tick. */
let callLog: string[];
/** Stream ids the live row was cleared for, with the end time written. */
let offlineWrites: [string, string][];
/** What clearing the live row does: true when it still named the stream. */
let offlineResult: () => Promise<boolean>;
let finished: unknown[];

mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Reports that only know the broadcaster resolve the user first; record them
// synchronously so the assertions below see them.
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => {
    reported.push(context);
  },
  userIdForBroadcaster: async () => null,
  resetBroadcasterUserIds: () => {},
}));
mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realClips = await import("@repo/supabase/queries/clips/clips");
mock.module("@repo/supabase/queries/clips/clips", () => ({
  ...realClips,
  upsertClips: async (_client: unknown, rows: unknown[]) => {
    if (upsertFails) throw new Error("upsert failed");
    upserts.push(rows);
  },
}));
const realLiveStatus = await import("@repo/supabase/queries/stream/live-status");
mock.module("@repo/supabase/queries/stream/live-status", () => ({
  ...realLiveStatus,
  getLiveBroadcasters: async () => liveRows,
  markBroadcasterOffline: async (_client: unknown, _broadcasterId: string, endedAt: Date, streamId: string) => {
    offlineWrites.push([streamId, endedAt.toISOString()]);
    return offlineResult();
  },
}));
// Spread the real exports: clip-sync imports more of this module than the watcher.
const realVods = await import("@repo/supabase/queries/stream/vods");
mock.module("@repo/supabase/queries/stream/vods", () => ({
  ...realVods,
  getVodVideoIdByStreamId: async () => dbVideoId,
  setVodVideoId: async (_client: unknown, streamId: string, videoId: string) => {
    callLog.push("setVodVideoId");
    videoIdWrites.push([streamId, videoId]);
    return true;
  },
}));
mock.module("@/modules/streams/stream-video", () => ({
  findVideoIdForStream: async () => {
    lookupCalls++;
    return lookupResult();
  },
}));
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getUserPreferencesByUserId: async () => {
    if (preferencesFail) throw new Error("db down");
    if (preferencesGate) await preferencesGate;
    return preferences;
  },
}));
mock.module("@repo/supabase/queries/stream/viewer-counts", () => ({
  insertViewerCount: async (_client: unknown, row: unknown) => {
    viewerInserts.push(row);
  },
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    streams = { getStreamWithAppToken: () => streamResult() };
    clips = {
      getClips: async (params: Record<string, unknown>) => {
        callLog.push("getClips");
        clipCalls.push(params);
        return clipPages.shift() ?? { data: [], pagination: {} };
      },
    };
  },
}));

const { backgroundWork } = await import("@/lib/background-work");

let watcher: typeof import("@/modules/streams/live-stream-watcher").liveStreamWatcher;
let clipWindowStart: typeof import("@/modules/streams/live-clips").clipWindowStart;

beforeAll(async () => {
  // A spy, not mock.module: clip-sync.test.ts needs the real module back.
  const clipSync = await import("@/modules/streams/clip-sync");
  spyOn(clipSync, "formatClipsForDB").mockImplementation((async (clips: Clip[]) => {
    if (formatGate) await formatGate;
    return clips.map((clip) => ({ twitch_clip_id: clip.id }));
  }) as never);

  spyOn(await import("@/modules/streams/finish-stream"), "finishStream").mockImplementation(async (ended) => {
    finished.push(ended);
  });

  const mod = await import("@/modules/streams/live-stream-watcher");
  watcher = mod.liveStreamWatcher;
  ({ clipWindowStart } = await import("@/modules/streams/live-clips"));
});

afterAll(() => {
  mock.restore();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * watch fires a tick of its own; wait for it so cases start from a
 * clean slate. Defaults to a stream that already has its video id, so the
 * backfill stays out of cases that aren't about it.
 */
const start = async (broadcasterId = BROADCASTER, streamId = STREAM_ID, videoId: string | null | undefined = "v0") => {
  watcher.watch({ broadcasterId, userId: "u1", streamId, videoId });
  await settle();
};

const clips = (...ids: string[]): Clip[] => ids.map((id) => ({ id, video_id: null }));

beforeEach(() => {
  streamResult = async () => liveStream();
  clipPages = [];
  clipCalls = [];
  upserts = [];
  upsertFails = false;
  viewerInserts = [];
  preferences = { sync_clips_on_end: true };
  preferencesFail = false;
  preferencesGate = null;
  liveRows = [];
  reported = [];
  formatGate = null;
  dbVideoId = "v0";
  videoIdWrites = [];
  lookupResult = async () => null;
  lookupCalls = 0;
  callLog = [];
  offlineWrites = [];
  offlineResult = async () => true;
  finished = [];
  setSystemTime(new Date("2026-09-20T11:00:00.000Z"));
});

afterEach(() => {
  for (const id of [BROADCASTER, "b2", "b3"]) if (watcher.isWatching(id)) watcher.unwatch(id);
  setSystemTime();
});

describe("clipWindowStart", () => {
  const started = new Date(STREAM_STARTED_AT);

  it("covers the whole stream before the first pull", () => {
    expect(clipWindowStart(started, null)).toEqual(started);
  });

  it("reaches 15 minutes back from the previous pull", () => {
    const last = new Date("2026-09-20T12:00:00.000Z");
    expect(clipWindowStart(started, last)).toEqual(new Date("2026-09-20T11:45:00.000Z"));
  });

  it("never reaches before the stream started", () => {
    const last = new Date("2026-09-20T10:05:00.000Z");
    expect(clipWindowStart(started, last)).toEqual(started);
  });
});

describe("clip window per tick", () => {
  it("asks for the whole stream on the first tick, with an explicit ended_at", async () => {
    await start();

    expect(clipCalls).toHaveLength(1);
    expect(clipCalls[0]).toMatchObject({
      broadcaster_id: BROADCASTER,
      started_at: STREAM_STARTED_AT,
      ended_at: "2026-09-20T11:00:00.000Z",
      first: 100,
    });
  });

  it("moves the window forward after a successful pull", async () => {
    await start();

    setSystemTime(new Date("2026-09-20T11:05:00.000Z"));
    await watcher.tick(BROADCASTER);

    expect(clipCalls[1]).toMatchObject({
      started_at: "2026-09-20T10:45:00.000Z",
      ended_at: "2026-09-20T11:05:00.000Z",
    });
  });

  it("keeps the old window when a pull fails", async () => {
    await start();

    upsertFails = true;
    clipPages = [{ data: clips("c1"), pagination: {} }];
    setSystemTime(new Date("2026-09-20T11:05:00.000Z"));
    await watcher.tick(BROADCASTER);
    expect(reported).toContain("live-stream-watcher.clips");

    upsertFails = false;
    setSystemTime(new Date("2026-09-20T11:10:00.000Z"));
    await watcher.tick(BROADCASTER);

    // Window still anchored on the 11:00 pull, not the failed 11:05 one.
    expect(clipCalls[2]).toMatchObject({ started_at: "2026-09-20T10:45:00.000Z" });
  });

  it("follows the cursor and upserts every page", async () => {
    clipPages = [
      { data: clips("c1", "c2"), pagination: { cursor: "p2" } },
      { data: clips("c3"), pagination: {} },
    ];
    await start();

    expect(clipCalls.map((c) => c.after)).toEqual([undefined, "p2"]);
    expect(upserts).toEqual([[{ twitch_clip_id: "c1" }, { twitch_clip_id: "c2" }], [{ twitch_clip_id: "c3" }]]);
  });

  it("stops at the page cap and still advances the window", async () => {
    clipPages = Array.from({ length: 6 }, (_, i) => ({ data: clips(`c${i}`), pagination: { cursor: `p${i + 1}` } }));
    await start();

    expect(clipCalls).toHaveLength(5);

    setSystemTime(new Date("2026-09-20T11:05:00.000Z"));
    await watcher.tick(BROADCASTER);
    expect(clipCalls[5]).toMatchObject({ started_at: "2026-09-20T10:45:00.000Z" });
  });

  it("skips clips when the user opted out", async () => {
    preferences = { sync_clips_on_end: false };
    await start();

    expect(viewerInserts).toHaveLength(1);
    expect(clipCalls).toHaveLength(0);
  });

  it("reports a preference that can't be read instead of swallowing it", async () => {
    preferencesFail = true;
    await start();

    expect(reported).toEqual(["live-stream-watcher.clips"]);
    expect(clipCalls).toHaveLength(0);
    expect(viewerInserts).toHaveLength(1);
  });
});

describe("stale ticks", () => {
  it("does not record a viewer sample after unwatch", async () => {
    await start();

    let release!: () => void;
    streamResult = () => new Promise((resolve) => (release = () => resolve(liveStream())));

    const inflight = watcher.tick(BROADCASTER);
    await settle();
    watcher.unwatch(BROADCASTER);
    release();
    await inflight;

    expect(viewerInserts).toHaveLength(1);
  });

  it("does not upsert clips after unwatch mid-pull", async () => {
    await start();

    let release!: () => void;
    formatGate = new Promise((resolve) => (release = resolve));
    clipPages = [{ data: clips("c1"), pagination: {} }];

    const inflight = watcher.tick(BROADCASTER);
    await settle();
    watcher.unwatch(BROADCASTER);
    release();
    await inflight;

    expect(upserts).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("writes no clips when the stream ended while the preference was read", async () => {
    await start();

    const gate = Promise.withResolvers<void>();
    preferencesGate = gate.promise;
    const inflight = watcher.tick(BROADCASTER);
    await settle();
    watcher.unwatch(BROADCASTER);
    clipPages = [{ data: clips("c1"), pagination: {} }];
    gate.resolve();
    await inflight;

    expect(upserts).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("does not write for the old stream after a restart with a new stream id", async () => {
    await start();

    let release!: () => void;
    streamResult = () => new Promise((resolve) => (release = () => resolve(liveStream())));
    const inflight = watcher.tick(BROADCASTER);
    await settle();

    streamResult = async () => liveStream("s2");
    await start(BROADCASTER, "s2");
    const insertsAfterRestart = viewerInserts.length;

    release();
    await inflight;

    expect(viewerInserts).toHaveLength(insertsAfterRestart);
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
  });
});

describe("unwatch", () => {
  it("keeps watching another stream when it names one", async () => {
    await start();
    watcher.unwatch(BROADCASTER, "s0");
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
    watcher.unwatch(BROADCASTER, STREAM_ID);
    expect(watcher.isWatching(BROADCASTER)).toBe(false);
  });
});

describe("stream lookup misses", () => {
  it("survives two empty /streams answers and stops on the third", async () => {
    await start();

    streamResult = async () => undefined;
    await watcher.tick(BROADCASTER);
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
    await watcher.tick(BROADCASTER);
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
    await watcher.tick(BROADCASTER);
    expect(watcher.isWatching(BROADCASTER)).toBe(false);
  });

  it("resets the miss count on a hit", async () => {
    await start();

    streamResult = async () => undefined;
    await watcher.tick(BROADCASTER);
    await watcher.tick(BROADCASTER);
    streamResult = async () => liveStream();
    await watcher.tick(BROADCASTER);
    streamResult = async () => undefined;
    await watcher.tick(BROADCASTER);
    await watcher.tick(BROADCASTER);

    expect(watcher.isWatching(BROADCASTER)).toBe(true);
  });

  it("stops when Twitch reports a different stream id", async () => {
    await start();

    streamResult = async () => liveStream("s2");
    await watcher.tick(BROADCASTER);

    expect(watcher.isWatching(BROADCASTER)).toBe(false);
    expect(viewerInserts).toHaveLength(1);
  });

  const missAt = async (time: string) => {
    streamResult = async () => undefined;
    setSystemTime(new Date(`2026-09-20T${time}.000Z`));
    await watcher.tick(BROADCASTER);
  };

  it("ends the stream after three misses, at the time of the first one", async () => {
    await start();
    await missAt("11:05:00");
    await missAt("11:10:00");
    expect(offlineWrites).toHaveLength(0);
    await missAt("11:15:00");

    expect(offlineWrites).toEqual([[STREAM_ID, "2026-09-20T11:05:00.000Z"]]);
    expect(finished).toEqual([
      { broadcasterId: BROADCASTER, userId: "u1", streamId: STREAM_ID, endedAt: new Date("2026-09-20T11:05:00.000Z") },
    ]);
  });

  it("ends the old stream when Twitch reports a different stream id", async () => {
    await start();
    streamResult = async () => liveStream("s2");
    await watcher.tick(BROADCASTER);

    expect(offlineWrites).toEqual([[STREAM_ID, "2026-09-20T11:00:00.000Z"]]);
    expect(finished).toHaveLength(1);
  });

  it("finishes nothing when the live row moved on or was cleared already", async () => {
    await start();
    offlineResult = async () => false;
    streamResult = async () => liveStream("s2");
    await watcher.tick(BROADCASTER);

    expect(watcher.isWatching(BROADCASTER)).toBe(false);
    expect(finished).toHaveLength(0);
  });

  it("keeps watching when the live row can't be cleared, and tries again next round", async () => {
    await start();
    offlineResult = async () => {
      throw new Error("db down");
    };
    for (const time of ["11:05:00", "11:10:00", "11:15:00"]) await missAt(time);
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
    expect(reported).toEqual(["live-stream-watcher.record"]);

    offlineResult = async () => true;
    await missAt("11:20:00");
    expect(watcher.isWatching(BROADCASTER)).toBe(false);
    expect(finished).toHaveLength(1);
  });

  it("leaves the end of the stream to stream.offline when that lands first", async () => {
    await start();
    offlineResult = async () => {
      watcher.unwatch(BROADCASTER);
      return true;
    };
    streamResult = async () => liveStream("s2");
    await watcher.tick(BROADCASTER);

    expect(finished).toHaveLength(0);
  });
});

describe("video id backfill", () => {
  it("attaches the archive once Twitch lists it, then stops looking", async () => {
    lookupResult = async () => "v1";
    await start(BROADCASTER, STREAM_ID, null);

    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toEqual([[STREAM_ID, "v1"]]);

    await watcher.tick(BROADCASTER);
    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toHaveLength(1);
  });

  it("gives up after the lookup budget when the channel has VODs off", async () => {
    await start(BROADCASTER, STREAM_ID, null);
    for (let i = 0; i < 8; i++) await watcher.tick(BROADCASTER);

    expect(lookupCalls).toBe(6);
    expect(videoIdWrites).toHaveLength(0);
    expect(viewerInserts).toHaveLength(9);
  });

  it("does nothing when stream.online already found the video", async () => {
    await start(BROADCASTER, STREAM_ID, "v1");
    await watcher.tick(BROADCASTER);

    expect(lookupCalls).toBe(0);
    expect(videoIdWrites).toHaveLength(0);
  });

  it("reads the row after a restart and skips Twitch when it already has a video", async () => {
    liveRows = [{ broadcaster_id: BROADCASTER, stream_id: STREAM_ID, user_id: "u1" }];
    dbVideoId = "v1";
    await watcher.resume();
    await settle();
    await watcher.tick(BROADCASTER);

    expect(lookupCalls).toBe(0);
    expect(videoIdWrites).toHaveLength(0);
  });

  it("reads the row after a restart and keeps looking when it has none", async () => {
    liveRows = [{ broadcaster_id: BROADCASTER, stream_id: STREAM_ID, user_id: "u1" }];
    dbVideoId = null;
    lookupResult = async () => "v1";
    await watcher.resume();
    await settle();

    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toEqual([[STREAM_ID, "v1"]]);
  });

  it("does not write the video id after unwatch mid-lookup", async () => {
    await start(BROADCASTER, STREAM_ID, null);

    let release!: () => void;
    lookupResult = () => new Promise((resolve) => (release = () => resolve("v1")));
    const inflight = watcher.tick(BROADCASTER);
    await settle();
    watcher.unwatch(BROADCASTER);
    release();
    await inflight;

    expect(videoIdWrites).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("attaches the video before pulling clips in the same tick", async () => {
    lookupResult = async () => "v1";
    await start(BROADCASTER, STREAM_ID, null);

    expect(callLog).toEqual(["setVodVideoId", "getClips"]);
  });
});

describe("resume", () => {
  it("watches the stream of every live row", async () => {
    liveRows = [
      { broadcaster_id: "b2", stream_id: "s2", user_id: "u2" },
      { broadcaster_id: "b3", stream_id: "s3", user_id: "u3" },
    ];
    // Twitch answers with each broadcaster's own stream id.
    const nextStreamId = ["s2", "s3"];
    streamResult = async () => liveStream(nextStreamId.shift());
    await watcher.resume();
    await settle();

    expect(watcher.isWatching("b2")).toBe(true);
    expect(watcher.isWatching("b3")).toBe(true);
    expect(watcher.watchedCount()).toBe(2);
  });

  it("keeps looking: a stream that is marked live after the start is watched too, once, until the watcher stops", async () => {
    const flush = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const looks = spyOn(watcher, "watch");
    jest.useFakeTimers();
    try {
      watcher.start();
      jest.advanceTimersByTime(1);
      await flush();
      expect(watcher.watchedCount()).toBe(0);

      // Marked live by the process that stops in this deploy.
      liveRows = [{ broadcaster_id: "b2", stream_id: STREAM_ID, user_id: "u2" }];
      jest.advanceTimersByTime(5 * 60_000);
      await flush();
      expect(watcher.isWatching("b2")).toBe(true);
      jest.advanceTimersByTime(5 * 60_000);
      await flush();
      expect(looks).toHaveBeenCalledTimes(1);

      await watcher.stop();
      liveRows.push({ broadcaster_id: "b3", stream_id: "s3", user_id: "u3" });
      jest.advanceTimersByTime(5 * 60_000);
      await flush();
      expect(watcher.isWatching("b3")).toBe(false);
    } finally {
      jest.useRealTimers();
      looks.mockRestore();
    }
  });

  it("watches nothing more when the list comes in after the stop", async () => {
    liveRows = [{ broadcaster_id: "b2", stream_id: "s2", user_id: "u2" }];
    expect(await watcher.resume(AbortSignal.abort())).toBe(0);
    expect(watcher.isWatching("b2")).toBe(false);
  });

  it("leaves a channel alone that it watches already, also when the list still has its last stream", async () => {
    await start(BROADCASTER, STREAM_ID);
    liveRows = [{ broadcaster_id: BROADCASTER, stream_id: "s0", user_id: "u1" }];
    expect(await watcher.resume()).toBe(0);
    await settle();
    expect(viewerInserts).toHaveLength(1);
  });

  it("keeps the record of the same stream and replaces it for a new one", async () => {
    await start();
    watcher.watch({ broadcasterId: BROADCASTER, userId: "u1", streamId: STREAM_ID });
    expect(watcher.watchedCount()).toBe(1);

    streamResult = async () => liveStream("s2");
    await start(BROADCASTER, "s2");
    expect(watcher.watchedCount()).toBe(1);
    expect(watcher.isWatching(BROADCASTER)).toBe(true);
  });
});

describe("stop", () => {
  it("clears the timers and lets a running round finish", async () => {
    const answer = Promise.withResolvers<Stream>();
    streamResult = () => answer.promise;
    const cleared = spyOn(globalThis, "clearInterval");
    await start();
    expect(backgroundWork.running()).toEqual([{ context: "live-stream-watcher.start", userId: "u1", streamId: STREAM_ID }]);

    await watcher.stop();
    expect(cleared).toHaveBeenCalledTimes(1);
    cleared.mockRestore();

    answer.resolve(liveStream());
    await settle();
    expect(viewerInserts).toHaveLength(1);
    expect(backgroundWork.running()).toEqual([]);
  });
});
