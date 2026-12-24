import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";

/**
 * Drives the poller through `tick()` directly; the 5-minute interval never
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
// Spread the real exports: clip-sync imports more of this module than the poller.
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

let poller: typeof import("@/modules/streams/viewer-count-poller").viewerCountPoller;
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

  const mod = await import("@/modules/streams/viewer-count-poller");
  poller = mod.viewerCountPoller;
  ({ clipWindowStart } = await import("@/modules/streams/live-clips"));
});

afterAll(() => {
  mock.restore();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * startPolling fires a tick of its own; wait for it so cases start from a
 * clean slate. Defaults to a stream that already has its video id, so the
 * backfill stays out of cases that aren't about it.
 */
const start = async (broadcasterId = BROADCASTER, streamId = STREAM_ID, videoId: string | null | undefined = "v0") => {
  poller.startPolling({ broadcasterId, userId: "u1", streamId, videoId });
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
  for (const id of [BROADCASTER, "b2", "b3"]) if (poller.isPolling(id)) poller.stopPolling(id);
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
    await poller.tick(BROADCASTER);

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
    await poller.tick(BROADCASTER);
    expect(reported).toContain("viewer-count-poller.clips");

    upsertFails = false;
    setSystemTime(new Date("2026-09-20T11:10:00.000Z"));
    await poller.tick(BROADCASTER);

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
    await poller.tick(BROADCASTER);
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

    expect(reported).toEqual(["viewer-count-poller.clips"]);
    expect(clipCalls).toHaveLength(0);
    expect(viewerInserts).toHaveLength(1);
  });
});

describe("stale ticks", () => {
  it("does not record a viewer sample after stopPolling", async () => {
    await start();

    let release!: () => void;
    streamResult = () => new Promise((resolve) => (release = () => resolve(liveStream())));

    const inflight = poller.tick(BROADCASTER);
    await settle();
    poller.stopPolling(BROADCASTER);
    release();
    await inflight;

    expect(viewerInserts).toHaveLength(1);
  });

  it("does not upsert clips after stopPolling mid-pull", async () => {
    await start();

    let release!: () => void;
    formatGate = new Promise((resolve) => (release = resolve));
    clipPages = [{ data: clips("c1"), pagination: {} }];

    const inflight = poller.tick(BROADCASTER);
    await settle();
    poller.stopPolling(BROADCASTER);
    release();
    await inflight;

    expect(upserts).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("writes no clips when the stream ended while the preference was read", async () => {
    await start();

    const gate = Promise.withResolvers<void>();
    preferencesGate = gate.promise;
    const inflight = poller.tick(BROADCASTER);
    await settle();
    poller.stopPolling(BROADCASTER);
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
    const inflight = poller.tick(BROADCASTER);
    await settle();

    streamResult = async () => liveStream("s2");
    await start(BROADCASTER, "s2");
    const insertsAfterRestart = viewerInserts.length;

    release();
    await inflight;

    expect(viewerInserts).toHaveLength(insertsAfterRestart);
    expect(poller.isPolling(BROADCASTER)).toBe(true);
  });
});

describe("stopPolling", () => {
  it("leaves the poller of another stream running when it names one", async () => {
    await start();
    poller.stopPolling(BROADCASTER, "s0");
    expect(poller.isPolling(BROADCASTER)).toBe(true);
    poller.stopPolling(BROADCASTER, STREAM_ID);
    expect(poller.isPolling(BROADCASTER)).toBe(false);
  });
});

describe("stream lookup misses", () => {
  it("survives two empty /streams answers and stops on the third", async () => {
    await start();

    streamResult = async () => undefined;
    await poller.tick(BROADCASTER);
    expect(poller.isPolling(BROADCASTER)).toBe(true);
    await poller.tick(BROADCASTER);
    expect(poller.isPolling(BROADCASTER)).toBe(true);
    await poller.tick(BROADCASTER);
    expect(poller.isPolling(BROADCASTER)).toBe(false);
  });

  it("resets the miss count on a hit", async () => {
    await start();

    streamResult = async () => undefined;
    await poller.tick(BROADCASTER);
    await poller.tick(BROADCASTER);
    streamResult = async () => liveStream();
    await poller.tick(BROADCASTER);
    streamResult = async () => undefined;
    await poller.tick(BROADCASTER);
    await poller.tick(BROADCASTER);

    expect(poller.isPolling(BROADCASTER)).toBe(true);
  });

  it("stops when Twitch reports a different stream id", async () => {
    await start();

    streamResult = async () => liveStream("s2");
    await poller.tick(BROADCASTER);

    expect(poller.isPolling(BROADCASTER)).toBe(false);
    expect(viewerInserts).toHaveLength(1);
  });

  const missAt = async (time: string) => {
    streamResult = async () => undefined;
    setSystemTime(new Date(`2026-09-20T${time}.000Z`));
    await poller.tick(BROADCASTER);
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
    await poller.tick(BROADCASTER);

    expect(offlineWrites).toEqual([[STREAM_ID, "2026-09-20T11:00:00.000Z"]]);
    expect(finished).toHaveLength(1);
  });

  it("finishes nothing when the live row moved on or was cleared already", async () => {
    await start();
    offlineResult = async () => false;
    streamResult = async () => liveStream("s2");
    await poller.tick(BROADCASTER);

    expect(poller.isPolling(BROADCASTER)).toBe(false);
    expect(finished).toHaveLength(0);
  });

  it("keeps polling when the live row can't be cleared, and tries again next round", async () => {
    await start();
    offlineResult = async () => {
      throw new Error("db down");
    };
    for (const time of ["11:05:00", "11:10:00", "11:15:00"]) await missAt(time);
    expect(poller.isPolling(BROADCASTER)).toBe(true);
    expect(reported).toEqual(["viewer-count-poller.record"]);

    offlineResult = async () => true;
    await missAt("11:20:00");
    expect(poller.isPolling(BROADCASTER)).toBe(false);
    expect(finished).toHaveLength(1);
  });

  it("leaves the end of the stream to stream.offline when that lands first", async () => {
    await start();
    offlineResult = async () => {
      poller.stopPolling(BROADCASTER);
      return true;
    };
    streamResult = async () => liveStream("s2");
    await poller.tick(BROADCASTER);

    expect(finished).toHaveLength(0);
  });
});

describe("video id backfill", () => {
  it("attaches the archive once Twitch lists it, then stops looking", async () => {
    lookupResult = async () => "v1";
    await start(BROADCASTER, STREAM_ID, null);

    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toEqual([[STREAM_ID, "v1"]]);

    await poller.tick(BROADCASTER);
    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toHaveLength(1);
  });

  it("gives up after the lookup budget when the channel has VODs off", async () => {
    await start(BROADCASTER, STREAM_ID, null);
    for (let i = 0; i < 8; i++) await poller.tick(BROADCASTER);

    expect(lookupCalls).toBe(6);
    expect(videoIdWrites).toHaveLength(0);
    expect(viewerInserts).toHaveLength(9);
  });

  it("does nothing when stream.online already found the video", async () => {
    await start(BROADCASTER, STREAM_ID, "v1");
    await poller.tick(BROADCASTER);

    expect(lookupCalls).toBe(0);
    expect(videoIdWrites).toHaveLength(0);
  });

  it("reads the row after a restart and skips Twitch when it already has a video", async () => {
    liveRows = [{ broadcaster_id: BROADCASTER, stream_id: STREAM_ID, user_id: "u1" }];
    dbVideoId = "v1";
    await poller.resume();
    await settle();
    await poller.tick(BROADCASTER);

    expect(lookupCalls).toBe(0);
    expect(videoIdWrites).toHaveLength(0);
  });

  it("reads the row after a restart and keeps looking when it has none", async () => {
    liveRows = [{ broadcaster_id: BROADCASTER, stream_id: STREAM_ID, user_id: "u1" }];
    dbVideoId = null;
    lookupResult = async () => "v1";
    await poller.resume();
    await settle();

    expect(lookupCalls).toBe(1);
    expect(videoIdWrites).toEqual([[STREAM_ID, "v1"]]);
  });

  it("does not write the video id after stopPolling mid-lookup", async () => {
    await start(BROADCASTER, STREAM_ID, null);

    let release!: () => void;
    lookupResult = () => new Promise((resolve) => (release = () => resolve("v1")));
    const inflight = poller.tick(BROADCASTER);
    await settle();
    poller.stopPolling(BROADCASTER);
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
  it("starts one poller per live row", async () => {
    liveRows = [
      { broadcaster_id: "b2", stream_id: "s2", user_id: "u2" },
      { broadcaster_id: "b3", stream_id: "s3", user_id: "u3" },
    ];
    // Twitch answers with each broadcaster's own stream id.
    const nextStreamId = ["s2", "s3"];
    streamResult = async () => liveStream(nextStreamId.shift());
    await poller.resume();
    await settle();

    expect(poller.isPolling("b2")).toBe(true);
    expect(poller.isPolling("b3")).toBe(true);
    expect(poller.getActivePollerCount()).toBe(2);
  });

  it("keeps the same stream's poller and replaces one for a new stream", async () => {
    await start();
    poller.startPolling({ broadcasterId: BROADCASTER, userId: "u1", streamId: STREAM_ID });
    expect(poller.getActivePollerCount()).toBe(1);

    streamResult = async () => liveStream("s2");
    await start(BROADCASTER, "s2");
    expect(poller.getActivePollerCount()).toBe(1);
    expect(poller.isPolling(BROADCASTER)).toBe(true);
  });
});

describe("stop", () => {
  it("clears the timers and lets a running round finish", async () => {
    const answer = Promise.withResolvers<Stream>();
    streamResult = () => answer.promise;
    const cleared = spyOn(globalThis, "clearInterval");
    await start();
    expect(backgroundWork.running()).toEqual([{ context: "viewer-count-poller.start", userId: "u1", streamId: STREAM_ID }]);

    await poller.stop();
    expect(cleared).toHaveBeenCalledTimes(1);
    cleared.mockRestore();

    answer.resolve(liveStream());
    await settle();
    expect(viewerInserts).toHaveLength(1);
    expect(backgroundWork.running()).toEqual([]);
  });
});
