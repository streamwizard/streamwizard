import { expect, test } from "bun:test";
import { createServerTestClient } from "../../lib/server-test-client";
import { createTestClient } from "../../lib/test-client";
import { listConnectedTwitchChannels, listTwitchIntegrationsWithToken } from "./scopes";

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

test("listTwitchIntegrationsWithToken reads every channel with a token, also past the 1000 rows of one request", async () => {
  const rows = Array.from({ length: 2501 }, (_, i) => ({
    user_id: `user-${String(i).padStart(4, "0")}`,
    twitch_user_id: String(i),
    access_token_ciphertext: i === 0 ? null : "encrypted",
  }));
  const { client } = createServerTestClient({ integrations_twitch: rows });
  const ids = (await listTwitchIntegrationsWithToken(client)).map((row) => row.twitch_user_id);
  expect(ids).toHaveLength(2500);
  expect(ids).toEqual(rows.slice(1).map((row) => row.twitch_user_id));
});
