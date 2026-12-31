import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchNextClips, resolveClipScope } from "./clip-rotation";

const FOLDERS = ["77777777-7777-4777-8777-777777777771", "77777777-7777-4777-8777-777777777772"];
const filter = { folderIds: FOLDERS, gameIds: ["g1"], creatorIds: [], isFeaturedOnly: false, minViewCount: 5, timeWindow: "all" };

/** The requests for the next clip from two folders. */
async function requestsFor(sort: string) {
  const requests: { url: URL; body: unknown }[] = [];
  const client = createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({ url: new URL(url), body: init.body ? JSON.parse(init.body as string) : null });
        return Response.json([]);
      }) as unknown as typeof fetch,
    },
  });
  const scope = await resolveClipScope(client, "user-1", FOLDERS);
  await fetchNextClips(client, { ...filter, sort }, scope!, { cursor: null, skipTwitchClipIds: ["Played"] });
  return requests;
}

// A folder can hold thousands of clips, so their ids never travel: one request, with the folders in it.
test("sorted clips from folders are one request with the folders, the filters and the order", async () => {
  const [request, ...more] = await requestsFor("most_viewed");
  expect(more).toEqual([]);
  expect(request!.url.pathname).toBe("/rest/v1/rpc/clips_in_folders");
  expect(request!.body).toEqual({ p_user_id: "user-1", p_folder_ids: FOLDERS });
  const { select: _columns, ...rest } = Object.fromEntries(request!.url.searchParams);
  expect(rest).toEqual({ game_id: "in.(g1)", view_count: "gte.5", order: "view_count.desc.nullslast,id.desc", limit: "10" });
});

test("a random clip from folders is one request with the folders too", async () => {
  const [request, ...more] = await requestsFor("random");
  expect(more).toEqual([]);
  expect(request!.url.pathname).toBe("/rest/v1/rpc/pick_random_clip_in_folders");
  expect(request!.body).toMatchObject({ p_user_id: "user-1", p_folder_ids: FOLDERS, p_game_ids: ["g1"], p_exclude_twitch_ids: ["Played"] });
});
