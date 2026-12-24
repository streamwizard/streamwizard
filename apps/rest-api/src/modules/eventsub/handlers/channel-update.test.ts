import { afterAll, beforeAll, expect, it, mock, spyOn } from "bun:test";

const steps: [string, unknown][] = [];
let saveFails = false;

mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/sentry", () => ({ reportError: (_error: unknown, context: string) => void steps.push(["report", context]) }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
const liveStatus = await import("@repo/supabase/queries/stream/live-status");
const { handleChannelUpdate } = await import("./channel-update");

beforeAll(async () => {
  spyOn(await import("@/modules/discord-live/posts"), "refreshGoLive").mockResolvedValue("skipped" as never);
  spyOn(await import("@/modules/discord-servers/stream-events"), "discordServersOnChannelUpdate").mockImplementation(
    (channel) => void steps.push(["discord servers", channel]),
  );
  spyOn(liveStatus, "upsertBroadcasterLiveStatus").mockImplementation(async (_, row) => {
    if (saveFails) throw new Error("database down");
    steps.push(["live row", row.title]);
  });
});
afterAll(() => void mock.restore());

const event = {
  ...{ broadcaster_user_id: "b1", broadcaster_user_login: "ann", broadcaster_user_name: "Ann" },
  ...{ title: "Finals", language: "en", category_id: "", category_name: "", content_classification_labels: [] },
};

it("gives the new title to the Discord servers of streamers, also when our own row can't be written", async () => {
  const channel = { broadcasterId: "b1", login: "ann", name: "Ann", title: "Finals", categoryId: null, category: null };
  await handleChannelUpdate(event, {} as never);
  expect(steps).toEqual([["discord servers", channel], ["live row", "Finals"]]);

  steps.length = 0;
  saveFails = true;
  await handleChannelUpdate(event, {} as never);
  expect(steps).toEqual([["discord servers", channel], ["report", "eventsub.channel-update"]]);
});
