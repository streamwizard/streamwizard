import { expect, test } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import { listConnectedTwitchChannels } from "./scopes";

test("listConnectedTwitchChannels leaves out channels whose login Twitch refused", async () => {
  const row = (id: string, refused: string | null) => ({
    user_id: `user-${id}`,
    twitch_user_id: id,
    twitch_scopes: ["bits:read"],
    login_refused_at: refused,
  });
  const client = createTestClient({ integrations_twitch: [row("1", null), row("2", "2026-12-01T00:00:00Z")] });
  expect((await listConnectedTwitchChannels(client)).map((channel) => channel.twitch_user_id)).toEqual(["1"]);
});
