import { expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import { forgetMemberNumbers } from "./member-numbers";

it("erases who left in one server, and nobody else", async () => {
  const row = (guild_id: string, user_id: string) => ({ guild_id, user_id, messages_sent: 1 });
  const { client } = createServerTestClient({ discord_daily_activity: [row("one", "1"), row("one", "2"), row("two", "1")] });
  await forgetMemberNumbers(client, "one", ["1", "3"]);
  const { data } = await client.from("discord_daily_activity").select("guild_id, user_id");
  expect((data ?? []).map(({ guild_id, user_id }) => [guild_id, user_id])).toEqual([["one", "2"], ["two", "1"]]);
});
