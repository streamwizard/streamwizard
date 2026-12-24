import { expect, test } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import { listUserTickets } from "./admin-users";

const USER = { userId: "user-1", discordUserId: "30000", guildId: "1" };

/** `[account, Discord account]` of the opener now and of whoever it was opened for. */
const ticket = (id: string, opener: [string | null, string], form: [string | null, string | null], guild_id = "1") => ({
  id,
  guild_id,
  opener_user_id: opener[0],
  opener_discord_user_id: opener[1],
  form_user_id: form[0],
  form_discord_user_id: form[1],
});

test("staff find a user's tickets by account or Discord id, also when one was handed over", async () => {
  const client = createTestClient({
    discord_tickets: [
      ticket("their own", ["user-1", "30000"], ["user-1", "30000"]),
      ticket("handed to somebody else", ["user-2", "40000"], ["user-1", "30000"]),
      ticket("handed to them", ["user-1", "30000"], ["user-2", "40000"]),
      ticket("handed on, from before they linked", [null, "40000"], [null, "30000"]),
      ticket("handed on, from another Discord account", ["user-2", "40000"], ["user-1", "30001"]),
      ticket("somebody else's", ["user-2", "40000"], ["user-2", "40000"]),
      ticket("somebody else's, form removed", [null, "40000"], [null, null]),
      ticket("in another server", [null, "30000"], [null, "30000"], "2"),
    ],
  });
  expect((await listUserTickets(client, USER)).map((row) => row.id)).toEqual([
    "their own",
    "handed to somebody else",
    "handed to them",
    "handed on, from before they linked",
    "handed on, from another Discord account",
  ]);
});
