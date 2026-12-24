import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_CLIPS_WIDGET_CONFIG, type ClipSourceMode } from "@repo/ui/components/overlay/types/clips";

// The editor's clip preview must pick clips the way the live widget does: by
// the filters of the chosen source mode, not by ids kept from another one.

const FOLDER_ID = "77777777-7777-4777-8777-777777777777";

type ClipFilter = { gameIds: string[]; creatorIds: string[]; clipTwitchIds?: string[]; broadcasterTwitchId: string | null };
let asked: ClipFilter | null = null;

const realAuth = { ...(await import("@/lib/auth")) };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ supabase: {}, user: { id: "user-1" }, broadcasterId: "1" }),
}));
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}) }));
const channelRead = spyOn(await import("@repo/supabase/queries/users/user"), "getTwitchUserIdByUserId").mockResolvedValue("tw-1");
const clipQueries = await import("@repo/supabase/queries/clips/clips");
spyOn(clipQueries, "getClipFolderJunctions").mockImplementation((async () => ({
  data: [{ clip_id: "FolderClip" }],
  error: null,
})) as never);
spyOn(clipQueries, "getOverlayClips").mockImplementation((async (_client: unknown, _fields: string, filter: ClipFilter) => {
  asked = filter;
  return { data: [], error: null };
}) as never);

const { getPreviewClips } = await import("./preview-clips");

beforeEach(() => {
  asked = null;
});
afterAll(() => {
  mock.restore();
  mock.module("@/lib/auth", () => realAuth);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
});

test.each([
  ["all", { gameIds: [], creatorIds: [], clipTwitchIds: undefined, broadcasterTwitchId: "tw-1" }],
  ["game", { gameIds: ["g1"], creatorIds: [], clipTwitchIds: undefined, broadcasterTwitchId: "tw-1" }],
  ["folders", { gameIds: [], creatorIds: [], clipTwitchIds: ["FolderClip"], broadcasterTwitchId: null }],
  ["custom", { gameIds: ["g1"], creatorIds: ["c1"], clipTwitchIds: ["FolderClip"], broadcasterTwitchId: null }],
] as Array<[ClipSourceMode, ClipFilter]>)("source mode %s previews by its own filters", async (sourceMode, expected) => {
  const { error } = await getPreviewClips({
    ...DEFAULT_CLIPS_WIDGET_CONFIG,
    sourceMode,
    folderIds: [FOLDER_ID],
    gameIds: ["g1"],
    creatorIds: ["c1"],
  });
  expect(error).toBeNull();
  expect(asked).toMatchObject(expected);
});

test("says the clips didn't load when the channel can't be read, not that there are none", async () => {
  channelRead.mockRejectedValueOnce(new Error("statement timeout"));
  expect(await getPreviewClips(DEFAULT_CLIPS_WIDGET_CONFIG)).toEqual({ clips: [], error: "Couldn't load preview clips. Try again?" });
  expect(asked).toBeNull();
});
