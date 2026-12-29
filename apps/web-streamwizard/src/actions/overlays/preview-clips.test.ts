import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_CLIPS_WIDGET_CONFIG, type ClipSourceMode } from "@repo/ui/components/overlay/types/clips";

// The editor's clip preview must pick clips the way the live widget does: from
// the whole library, by the filters of the chosen source mode.

const FOLDER_ID = "77777777-7777-4777-8777-777777777777";
const CLIP_ID = "88888888-8888-4888-8888-888888888888";

let signedIn: boolean;
let queries: URLSearchParams[];
let rows: { id: string; twitch_clip_id: string; view_count: number }[];
let randomArgs: Record<string, unknown> | null;

const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => (signedIn ? { supabase: {}, user: { id: "user-1" }, broadcasterId: "1" } : null),
}));
const { createClient } = await import("@supabase/supabase-js");
const admin = createClient("http://db.local", "key", {
  global: {
    fetch: (async (url: string) => {
      queries.push(new URL(url).searchParams);
      return Response.json(rows);
    }) as unknown as typeof fetch,
  },
});
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => admin }));
const channelRead = spyOn(await import("@repo/supabase/queries/users/user"), "getTwitchUserIdByUserId").mockResolvedValue("tw-1");
const clipQueries = await import("@repo/supabase/queries/clips/clips");
const folderRead = spyOn(clipQueries, "getClipFolderJunctions");
spyOn(clipQueries, "pickRandomOverlayClip").mockImplementation((async (_client: unknown, args: Record<string, unknown>) => {
  randomArgs = args;
  return { data: rows[0] ?? null, error: null };
}) as never);

const { getNextPreviewClip } = await import("./preview-clips");
const sorted = { ...DEFAULT_CLIPS_WIDGET_CONFIG, sort: "most_viewed" as const };

beforeEach(() => {
  signedIn = true;
  queries = [];
  rows = [{ id: CLIP_ID, twitch_clip_id: "FunnyClip", view_count: 7 }];
  randomArgs = null;
  folderRead.mockResolvedValue({ data: [{ clip_id: "FolderClip" }], error: null } as never);
});
afterAll(() => {
  mock.restore();
  mock.module("@/lib/auth", () => realAuth);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
});

const own = { user_id: "eq.user-1", broadcaster_id: "eq.tw-1", twitch_clip_id: null };
const fromFolder = { user_id: null, broadcaster_id: null, twitch_clip_id: "in.(FolderClip)" };
test.each([
  ["all", { ...own, game_id: null, creator_id: null }],
  ["game", { ...own, game_id: "in.(g1)", creator_id: null }],
  ["folders", { ...fromFolder, game_id: null, creator_id: null }],
  ["custom", { ...fromFolder, game_id: "in.(g1)", creator_id: "in.(c1)" }],
] as Array<[ClipSourceMode, Record<string, string | null>]>)("source mode %s previews by its own filters", async (sourceMode, expected) => {
  const next = await getNextPreviewClip({ ...sorted, sourceMode, folderIds: [FOLDER_ID], gameIds: ["g1"], creatorIds: ["c1"] }, null, []);
  expect(next).toMatchObject({ status: "clip", clip: { clipId: "FunnyClip" }, videoUrl: "/api/overlays/preview/stream?clipId=FunnyClip" });
  expect(Object.fromEntries(Object.keys(expected).map((name) => [name, queries[0]!.get(name)]))).toEqual(expected);
});

test("goes on after the clip that played, and from the top at the end", async () => {
  const first = await getNextPreviewClip(sorted, null, []);
  if (first.status !== "clip") throw new Error(first.status);
  expect(first.cursor).toEqual({ sort: "most_viewed", sortValue: 7, clipId: CLIP_ID });
  expect(queries[0]!.has("or")).toBe(false);

  rows = [];
  expect(await getNextPreviewClip(sorted, first.cursor, [])).toEqual({ status: "empty" });
  expect(queries.slice(1).map((q) => q.get("or"))).toEqual([`(view_count.lt."7",and(view_count.eq."7",id.lt.${CLIP_ID}))`, null]);

  // The place in one sort order means nothing in another.
  await getNextPreviewClip({ ...sorted, sort: "newest" }, first.cursor, []);
  expect(queries.at(-1)!.has("or")).toBe(false);
});

test("a random draw comes last to what just played, and takes only clip ids", async () => {
  await getNextPreviewClip({ ...sorted, sort: "random" }, null, ["Earlier", "not a clip id!", "JustNow"]);
  expect(randomArgs).toMatchObject({ p_user_id: "user-1", p_broadcaster_id: "tw-1", p_exclude_twitch_ids: ["Earlier", "JustNow"] });
});

test("an empty folder and a channel that isn't linked have no clips, without a query for them", async () => {
  folderRead.mockResolvedValue({ data: [], error: null } as never);
  expect(await getNextPreviewClip({ ...sorted, sourceMode: "folders", folderIds: [FOLDER_ID] }, null, [])).toEqual({ status: "empty" });
  channelRead.mockResolvedValueOnce(null);
  expect(await getNextPreviewClip(sorted, null, [])).toEqual({ status: "empty" });
  expect(queries).toEqual([]);
});

test("a read that fails is not an empty library, and keeps the place", async () => {
  const cursor = { sort: "most_viewed", sortValue: 7, clipId: CLIP_ID };
  channelRead.mockRejectedValueOnce(new Error("statement timeout"));
  expect(await getNextPreviewClip(sorted, cursor, [])).toEqual({ status: "failed", cursor });
  folderRead.mockResolvedValue({ data: null, error: new Error("statement timeout") } as never);
  expect(await getNextPreviewClip({ ...sorted, sourceMode: "folders", folderIds: [FOLDER_ID] }, cursor, [])).toEqual({ status: "failed", cursor });
  signedIn = false;
  expect(await getNextPreviewClip(sorted, null, [])).toEqual({ status: "failed", cursor: null });
  expect(queries).toEqual([]);
});
