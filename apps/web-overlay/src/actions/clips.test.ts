import { beforeEach, describe, expect, mock, test } from "bun:test";
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";

/**
 * getNextOverlayClip runs on the service role. It used to take the owner's
 * user id and the widget config from the caller, so anyone could page through
 * another streamer's clip library and mint signed MP4 URLs for it. It now
 * takes the overlay's subscriber_token and item id, and everything else is
 * looked up from those.
 */

/** A new streamer with a new overlay for every test: the calls per owner and the looked-up items are remembered. */
let token: string;
let scene: { id: string; user_id: string };
const OTHER_TOKEN = "b".repeat(64);
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const FOREIGN_ITEM_ID = "44444444-4444-4444-8444-444444444444";
/** Another owner's scene, for the sorts that page through the library. Every item id is its own widget. */
let sortedToken: string;
let sortedScene: { id: string; user_id: string };
const newToken = () => crypto.randomUUID().replaceAll("-", "").repeat(2);
const newScene = () => ({ id: crypto.randomUUID(), user_id: crypto.randomUUID() });
const MOST_VIEWED_ITEM_ID = "99999999-9999-4999-8999-999999999991";
const NEWEST_ITEM_ID = "99999999-9999-4999-8999-999999999992";
const SORTED_ITEMS: Record<string, string> = { [MOST_VIEWED_ITEM_ID]: "most_viewed", [NEWEST_ITEM_ID]: "newest" };
/** One item per source mode, each with ids left in every filter from the other modes. */
const SOURCE_MODE_ITEMS: Record<string, string> = {
  "66666666-6666-4666-8666-666666666660": "all",
  "66666666-6666-4666-8666-666666666661": "game",
  "66666666-6666-4666-8666-666666666662": "folders",
  "66666666-6666-4666-8666-666666666663": "custom",
};
const FOLDER_ID = "77777777-7777-4777-8777-777777777777";
/** Items with 1 MB of settings. They aren't clip widgets, so each call is one lookup and nothing else. */
const bigItemId = (n: number) => `12121212-1212-4212-8212-${String(n).padStart(12, "0")}`;
let itemLookups: string[] = [];

let excluded: string[] = [];
let clipQueries: { userId: string | null }[];
let clipFilters: { folders: string[] | null; games: string[]; creators: string[] } | null;
let clipId: string;
let clipCounter = 0;
let itemType: string;
/** The library in sort order, for the sequential sorts. */
let library: { id: string; twitch_clip_id: string; view_count: number }[];
let sequentialQueries: string[];
let queryError: unknown;

mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: {} }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
// Spread the real exports: bun shares module mocks across test files, so a
// mock with only these functions breaks later files that import others.
const realOverlayQueries = await import("@repo/supabase/queries/overlays/overlays");
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlayQueries,
  getOverlaySceneBySubscriberToken: async (_client: unknown, asked: string) => ({
    data: asked === token ? scene : asked === sortedToken ? sortedScene : null,
  }),
  getOverlayItemById: async (_client: unknown, itemId: string, sceneId: string) => {
    itemLookups.push(itemId);
    if (itemId.startsWith("12121212")) {
      return { data: { id: itemId, type: "text_widget", config: { text: "a".repeat(1024 * 1024) } } };
    }
    const sourceMode = SOURCE_MODE_ITEMS[itemId];
    if (sceneId === scene.id && sourceMode) {
      const config = { sourceMode, sort: "random", folderIds: [FOLDER_ID], gameIds: ["g1"], creatorIds: ["c1"] };
      return { data: { id: itemId, type: "clips_widget", config } };
    }
    const sort = sceneId === scene.id ? (itemId === ITEM_ID ? "random" : undefined) : SORTED_ITEMS[itemId];
    return { data: sort ? { id: itemId, type: itemType, config: { sort, folderIds: [] } } : null };
  },
}));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchUserIdByUserId: async (_client: unknown, userId: string) => `twitch-of-${userId}`,
}));
mock.module("@repo/supabase/queries/clips/clips", () => ({
  // Filters and ordering are the builder's business; this one pages through
  // `library` from the row the keyset condition names.
  createOverlayPlaylistClipQuery: () => {
    let after = "";
    const query = {
      eq: () => query,
      order: () => query,
      or: (condition: string) => {
        after = condition;
        return query;
      },
      limit: async (count: number) => {
        sequentialQueries.push(after);
        if (queryError) return { data: null, error: queryError };
        const start = after ? library.findIndex((row) => after.includes(row.id)) + 1 : 0;
        return { data: library.slice(start, start + count).map(clipRow), error: null };
      },
    };
    return query;
  },
  // The items with folders in this file all play in random order.
  createFolderClipQuery: () => {
    throw new Error("not mocked");
  },
  pickRandomOverlayClip: async (_client: unknown, args: RandomArgs) => pickRandom(args, null),
  pickRandomClipInFolders: async (_client: unknown, args: RandomArgs & { p_folder_ids: string[] }) => pickRandom(args, args.p_folder_ids),
}));

interface RandomArgs {
  p_user_id: string | null;
  p_game_ids: string[];
  p_creator_ids: string[];
  p_exclude_twitch_ids: string[];
}

function pickRandom(args: RandomArgs, folders: string[] | null) {
  excluded = args.p_exclude_twitch_ids;
  clipQueries.push({ userId: args.p_user_id });
  clipFilters = { folders, games: args.p_game_ids, creators: args.p_creator_ids };
  return { data: clipRow({ id: "55555555-5555-4555-8555-555555555555", twitch_clip_id: clipId, view_count: 1 }), error: null };
}

// Helix is mocked rather than @/lib/clip-download-url, so the real download-URL
// cache and error classification run here too (and so twitch.test.ts, which
// tests that module, isn't handed a mock of it: bun's module mocks are global).
let download: (clip: { clip_id: string }) => Promise<{ data: { landscape_download_url?: string }[] }>;
let downloadCalls: number;
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    clips = {
      getClipDownloadUrl: async (clip: { clip_id: string }) => {
        downloadCalls++;
        return download(clip);
      },
    };
  },
}));

function clipRow(row: { id: string; twitch_clip_id: string; view_count: number }) {
  return {
    ...row,
    broadcaster_id: "b1",
    title: "t",
    creator_name: "c",
    game_name: null,
    created_at_twitch: "2026-10-01T00:00:00Z",
    duration: 10,
  };
}

/** `count` clips, most viewed first, with Twitch ids no other test uses. */
function makeLibrary(count: number) {
  clipCounter++;
  return Array.from({ length: count }, (_, i) => ({
    id: `66666666-6666-4666-8666-${String(i).padStart(12, "0")}`,
    twitch_clip_id: `Seq-${clipCounter}-${i}`,
    view_count: 1000 - i,
  }));
}

const PLAYABLE = { data: [{ landscape_download_url: "https://clips.example/x.mp4" }] };

function helix429(): AxiosError {
  const config = { headers: {} } as InternalAxiosRequestConfig;
  const response = { status: 429, statusText: "", headers: {}, config, data: {} } as AxiosResponse;
  return new AxiosError("Request failed", undefined, config, null, response);
}

const { getNextOverlayClip } = await import("./clips");

describe("getNextOverlayClip", () => {
  beforeEach(() => {
    [token, sortedToken] = [newToken(), newToken()];
    [scene, sortedScene] = [newScene(), newScene()];
    clipQueries = [];
    clipFilters = null;
    itemType = "clips_widget";
    library = [];
    sequentialQueries = [];
    queryError = null;
    download = async () => ({ data: [{ landscape_download_url: "https://clips.example/x.mp4" }] });
    downloadCalls = 0;
    clipId = `Clip-${++clipCounter}`;
  });

  test("serves the scene owner's clips for the overlay's own item", async () => {
    const next = await getNextOverlayClip(token, ITEM_ID, null, []);
    expect(next.clip && next.videoUrl).toBe("https://clips.example/x.mp4");
    expect(clipQueries).toEqual([{ userId: scene.user_id }]);
  });

  test("refuses a wrong token, a foreign item or a non-clips item without touching clips", async () => {
    expect((await getNextOverlayClip(OTHER_TOKEN, ITEM_ID, null, [])).clip).toBeNull();
    expect((await getNextOverlayClip("not-a-token", ITEM_ID, null, [])).clip).toBeNull();
    expect((await getNextOverlayClip(token, FOREIGN_ITEM_ID, null, [])).clip).toBeNull();
    // An old-style call (owner id + config object) matches nothing.
    expect((await getNextOverlayClip(scene.user_id, { folderIds: [] } as never, null, [])).clip).toBeNull();
    expect(clipQueries).toEqual([]);
  });

  test("a transient Twitch error doesn't mark the clip dead or move on to the next one", async () => {
    download = async () => {
      throw helix429();
    };
    expect(await getNextOverlayClip(token, ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "failed" });
    expect(downloadCalls).toBe(1);

    download = async () => ({ data: [{ landscape_download_url: "https://clips.example/x.mp4" }] });
    expect(await getNextOverlayClip(token, ITEM_ID, null, [])).toMatchObject({ videoUrl: "https://clips.example/x.mp4" });
  });

  test("a clip Twitch has no download for is skipped from then on", async () => {
    download = async () => ({ data: [] });
    // The mock always picks the same clip, so after it is marked dead every
    // attempt lands on a known-dead clip and no further download is tried.
    expect(await getNextOverlayClip(token, ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "failed" });
    expect(downloadCalls).toBe(1);
    expect(await getNextOverlayClip(token, ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "failed" });
    expect(downloadCalls).toBe(1);
  });

  test("the clip that just played is the last to come back, and one without a download comes after it", async () => {
    download = async () => ({ data: [] });
    await getNextOverlayClip(token, ITEM_ID, null, ["PlayedOne", "PlayedTwo", "JustPlayed"]);
    expect(excluded.slice(0, 2).sort()).toEqual(["PlayedOne", "PlayedTwo"]);
    expect(excluded[2]).toBe("JustPlayed");
    expect(excluded.indexOf(clipId)).toBeGreaterThan(2);
  });

  test("a malformed cursor or exclude list starts the rotation over instead of failing", async () => {
    const next = await getNextOverlayClip(
      token,
      ITEM_ID,
      { sortValue: { nested: true }, clipId: "not-a-guid" } as never,
      ["ok-id", 42, "bad id!"] as never,
    );
    expect(next.clip && next.videoUrl).toBe("https://clips.example/x.mp4");
  });

  test("a failed clip query is a failure, not an empty set", async () => {
    queryError = { code: "57014", message: "statement timeout" };
    expect(await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "failed" });
    queryError = null;
    expect(await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "empty" });
  });

  test("a sorted rotation gets past any number of clips without a download", async () => {
    library = makeLibrary(20);
    const playable = library[18]!.twitch_clip_id;
    download = async ({ clip_id }) => (clip_id === playable ? PLAYABLE : { data: [] });

    let next = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, null, []);
    for (let i = 0; i < 6 && !next.clip; i++) {
      next = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, next.cursor, []);
    }
    expect(next.clip?.twitchClipId).toBe(playable);

    // The dead ones are remembered: going round again asks Twitch for none of them.
    downloadCalls = 0;
    next = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, null, []);
    expect(next.clip?.twitchClipId).toBe(playable);
    expect(downloadCalls).toBe(0);
  });

  test("a rate-limited download keeps the place in the rotation", async () => {
    library = makeLibrary(3);
    const first = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, null, []);
    download = async () => {
      throw helix429();
    };
    const limited = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, first.cursor, []);
    expect(limited).toEqual({ clip: null, reason: "failed", cursor: first.cursor });
  });

  test("the end of the library wraps to the first clip", async () => {
    library = makeLibrary(2);
    const second = { sort: "most_viewed", sortValue: 999, clipId: library[1]!.id } as const;
    const next = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, second, []);
    expect(next.clip?.twitchClipId).toBe(library[0]!.twitch_clip_id);
  });

  test("a place in another sort starts the new one from the top", async () => {
    library = makeLibrary(3);
    const newest = await getNextOverlayClip(sortedToken, NEWEST_ITEM_ID, null, []);
    expect(newest.cursor?.sort).toBe("newest");
    const next = await getNextOverlayClip(sortedToken, MOST_VIEWED_ITEM_ID, newest.cursor, []);
    expect(next.clip?.twitchClipId).toBe(library[0]!.twitch_clip_id);
    expect(sequentialQueries).toEqual(["", ""]);
  });

  test("a cursor value is quoted with its backslashes and quotes escaped", async () => {
    library = makeLibrary(2);
    const clipId = library[0]!.id;
    const sortValue = String.raw`a\"b"c`;
    await getNextOverlayClip(sortedToken, NEWEST_ITEM_ID, { sort: "newest", sortValue, clipId }, []);

    const quoted = String.raw`"a\\\"b\"c"`;
    expect(sequentialQueries[0]).toBe(`created_at_twitch.lt.${quoted},and(created_at_twitch.eq.${quoted},id.lt.${clipId})`);
  });

  test("only the filters of the chosen source mode apply; ids kept from another mode don't", async () => {
    const seen: Record<string, typeof clipFilters> = {};
    for (const [itemId, mode] of Object.entries(SOURCE_MODE_ITEMS)) {
      clipId = `Clip-${++clipCounter}`;
      await getNextOverlayClip(token, itemId, null, []);
      seen[mode] = clipFilters;
      expect(clipQueries.at(-1)).toEqual({ userId: scene.user_id });
    }
    expect(seen).toEqual({
      all: { folders: null, games: [], creators: [] },
      game: { folders: null, games: ["g1"], creators: [] },
      folders: { folders: [FOLDER_ID], games: [], creators: [] },
      custom: { folders: [FOLDER_ID], games: ["g1"], creators: ["c1"] },
    });
  });

  test("the items remembered between calls stay under a total size", async () => {
    const ask = (n: number) => getNextOverlayClip(token, bigItemId(n), null, []);
    await ask(0);
    itemLookups = [];
    await ask(0);
    expect(itemLookups).toEqual([]);

    for (let n = 1; n <= 40; n++) await ask(n);
    itemLookups = [];
    await ask(40);
    await ask(0);
    expect(itemLookups).toEqual([bigItemId(0)]);
  });

  test("limits each scene owner to 30 calls a minute", async () => {
    let served = 0;
    for (let i = 0; i < 40; i++) if ((await getNextOverlayClip(token, ITEM_ID, null, [])).clip) served++;
    expect(served).toBe(30);
    expect(await getNextOverlayClip(token, ITEM_ID, null, [])).toMatchObject({ clip: null, reason: "failed" });
  });
});
