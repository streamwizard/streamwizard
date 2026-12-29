import { expect, test } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import { getOverviewStats } from "./stats";

test("a live streamer goes by the name the channel has now, not the one from the start of the stream", async () => {
  const live = { is_live: true, title: "Hi", category_name: "Art", stream_started_at: "2026-12-29T10:00:00Z" };
  const client = createTestClient({
    broadcaster_live_status: [
      { ...live, broadcaster_id: "1001", broadcaster_name: "OldName", integrations_twitch: { twitch_username: "NewName" } },
      { ...live, broadcaster_id: "1002", broadcaster_name: "Gone", is_live: false, integrations_twitch: { twitch_username: "Gone" } },
    ],
  });
  const { liveStreamers } = await getOverviewStats(client);
  expect(liveStreamers.map(({ broadcaster_id, name }) => [broadcaster_id, name])).toEqual([["1001", "NewName"]]);
});
