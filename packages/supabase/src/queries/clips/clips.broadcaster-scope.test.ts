import { beforeEach, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { getClipBroadcasterId } from "./clips";

// The web app runs this on the service role to pick the channel whose Twitch
// token fetches a clip's video, so the owner and folder filters are what tie
// the answer to the signed-in user.

const OWNER = "user-owner";
const FILER = "user-filer";
const STRANGER = "user-stranger";

let tables: { clips: TestRow[]; clip_folder_junction: TestRow[] };
let client: SupabaseClient<Database>;

beforeEach(() => {
  tables = {
    clips: [
      { twitch_clip_id: "OwnersClip", user_id: OWNER, broadcaster_id: "1001" },
      { twitch_clip_id: "UnfiledClip", user_id: OWNER, broadcaster_id: "1001" },
    ],
    clip_folder_junction: [
      { id: "j1", clip_id: "OwnersClip", user_id: FILER, folder_id: "f1" },
      { id: "j2", clip_id: "OwnersClip", user_id: FILER, folder_id: "f2" },
      { id: "j3", clip_id: "DeletedClip", user_id: FILER, folder_id: "f1" },
    ],
  };
  client = createTestClient(tables);
});

test("the account that synced a clip gets its channel", async () => {
  expect(await getClipBroadcasterId(client, "OwnersClip", OWNER)).toBe("1001");
  expect(await getClipBroadcasterId(client, "UnfiledClip", OWNER)).toBe("1001");
});

test("a user who filed another channel's clip in their folders gets its channel", async () => {
  expect(await getClipBroadcasterId(client, "OwnersClip", FILER)).toBe("1001");
});

test("a user who neither owns nor filed the clip gets nothing", async () => {
  expect(await getClipBroadcasterId(client, "OwnersClip", STRANGER)).toBeNull();
  expect(await getClipBroadcasterId(client, "UnfiledClip", FILER)).toBeNull();
});

test("another user's folder entry doesn't count", async () => {
  tables.clip_folder_junction.push({ id: "j4", clip_id: "UnfiledClip", user_id: FILER, folder_id: "f1" });

  expect(await getClipBroadcasterId(client, "UnfiledClip", STRANGER)).toBeNull();
  expect(await getClipBroadcasterId(client, "UnfiledClip", FILER)).toBe("1001");
});

test("a clip that isn't synced gets nothing, also when a folder entry still names it", async () => {
  expect(await getClipBroadcasterId(client, "NoSuchClip", OWNER)).toBeNull();
  expect(await getClipBroadcasterId(client, "DeletedClip", FILER)).toBeNull();
});
