import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_CLIPS_WIDGET_CONFIG } from "@repo/ui/components/overlay/types/clips";

// The editor's preview reads clips in folders with the service role, because a
// folder may hold other channels' clips. These pin what that read is tied to:
// the signed-in user's own folders. Everything else uses the user's client.

const FOLDER = "77777777-7777-4777-8777-777777777777";

let signedIn: boolean;
let filed: string[];
let requests: { as: "user" | "service"; table: string; params: Record<string, string> }[];

const clientAs = (as: "user" | "service") =>
  createClient("http://db.test", "key", {
    global: {
      fetch: (async (url: string) => {
        const { pathname, searchParams } = new URL(url);
        const table = pathname.replace("/rest/v1/", "");
        requests.push({ as, table, params: Object.fromEntries(searchParams) });
        if (table === "clip_folder_junction") return Response.json(filed.map((clip_id) => ({ clip_id })));
        return Response.json([{ id: "1", twitch_clip_id: "FunnyClip" }]);
      }) as unknown as typeof fetch,
    },
  });

// Spread the real exports: bun shares module mocks across test files.
const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => (signedIn ? { supabase: clientAs("user"), user: { id: "user-1" }, broadcasterId: "tw-1" } : null),
}));
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => clientAs("service") }));
const realUser = { ...(await import("@repo/supabase/queries/users/user")) };
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, getTwitchUserIdByUserIdMaybe: async () => "tw-1" }));

const { getPreviewClips } = await import("./preview-clips");
const config = { ...DEFAULT_CLIPS_WIDGET_CONFIG, sort: "newest" as const };

beforeEach(() => {
  signedIn = true;
  filed = ["OwnClip", "OtherChannelsClip"];
  requests = [];
});
afterAll(() => {
  mock.module("@/lib/auth", () => realAuth);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  mock.module("@repo/supabase/queries/users/user", () => realUser);
});

test("clips in folders are read with the service role, by the ids in the user's own folders", async () => {
  const { clips, error } = await getPreviewClips({ ...config, folderIds: [FOLDER] });

  expect(error).toBeNull();
  expect(clips.map((clip) => clip.twitch_clip_id)).toEqual(["FunnyClip"]);
  expect(requests.map(({ as, table }) => `${as}:${table}`)).toEqual(["user:clip_folder_junction", "service:clips"]);
  expect(requests[0]!.params).toMatchObject({ user_id: "eq.user-1", folder_id: `in.(${FOLDER})` });
  expect(requests[1]!.params.twitch_clip_id).toBe("in.(OwnClip,OtherChannelsClip)");
  expect(requests[1]!.params.select).not.toContain("user_id");
});

test("folders without clips read no clips at all", async () => {
  filed = [];
  expect(await getPreviewClips({ ...config, folderIds: [FOLDER] })).toEqual({ clips: [], error: null });
  expect(requests.map(({ as, table }) => `${as}:${table}`)).toEqual(["user:clip_folder_junction"]);
});

test("without folders the user's own client reads their channel", async () => {
  await getPreviewClips({ ...config, folderIds: [] });
  expect(requests.map(({ as, table }) => `${as}:${table}`)).toEqual(["user:clips"]);
  expect(requests[0]!.params.broadcaster_id).toBe("eq.tw-1");
});

test("a signed-out caller reads nothing", async () => {
  signedIn = false;
  expect(await getPreviewClips({ ...config, folderIds: [FOLDER] })).toEqual({ clips: [], error: "Unauthorized" });
  expect(requests).toEqual([]);
});
