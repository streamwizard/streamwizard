import { beforeEach, expect, test } from "bun:test";
import type { APIEmbed } from "discord.js";
import * as bot from "@/test/fake-bot";
import { joinStreamerServer } from "@/modules/ticket-panels/test-support";
import { fillServer } from "@/test/fill-server";
import { functions, rowsOf } from "@/test/fake-database";

// A ticket in our own server is about StreamWizard, so our staff see who the
// opener is here. In a streamer's server it's between them and their viewer.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");

const { OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const NOBODY = "90000000000000003";
const ACCOUNT = "account-of-the-opener";

beforeEach(() => {
  bot.resetBot();
  joinStreamerServer(STREAMER);
  for (const id of [OWN_SERVER, NOBODY]) {
    bot.inServer(id);
    fillServer(id);
  }
  for (const id of [OWN_SERVER, STREAMER, NOBODY]) dropServerCaches(id);
  // Nobody has a ticket yet.
  rowsOf("discord_tickets").length = 0;
  functions.next_ticket_number = () => 7;
  rowsOf("integrations_discord").push({ user_id: ACCOUNT, discord_user_id: bot.MEMBER_ID });
  rowsOf("users").push({ id: ACCOUNT, name: "Their name with us", email: "opener@example.test" });
});

/** Opens a ticket and gives back its row, and everything that was posted in the new channel. */
async function openTicket(guildId: string) {
  bot.submitForm(guildId, "ticket:submit:bug");
  await bot.settle();
  const posts = bot.sent.filter(({ method, path }) => method === "POST" && /^\/channels\/\d+\/messages$/.test(path));
  return {
    row: rowsOf("discord_tickets")[0],
    posted: JSON.stringify(posts.map(({ body }) => body)),
    fields: posts.flatMap(({ body }) => (body as { embeds?: APIEmbed[] }).embeds ?? []).flatMap(({ fields = [] }) => fields.map(({ name }) => name)),
  };
}

test("in our own server staff see the account of whoever opened it", async () => {
  const { row, posted, fields } = await openTicket(OWN_SERVER);
  expect(row).toMatchObject({ opener_user_id: ACCOUNT });
  expect(fields).toContain("StreamWizard account");
  expect(posted).toContain("Their name with us");
  expect(bot.trace(OWN_SERVER)).toContain("database log ticket.opened");
  expect(bot.tracked.map(({ event }) => event)).toEqual(["support_ticket_opened"]);
});

test("in a streamer's server nobody learns that the opener has an account with us", async () => {
  const { row, posted, fields } = await openTicket(STREAMER);
  expect(row).toMatchObject({ guild_id: STREAMER, opener_discord_user_id: bot.MEMBER_ID, opener_user_id: null });
  expect(fields).toContain("Category");
  expect(fields).not.toContain("StreamWizard account");
  expect(posted).not.toContain("Their name with us");
  expect(bot.trace(STREAMER).filter((line) => line.startsWith("database log") || line.startsWith("posthog"))).toEqual([]);
});

test("in nobody's server no ticket opens", async () => {
  expect((await openTicket(NOBODY)).row).toBeUndefined();
  expect(bot.trace(NOBODY)).toEqual(["discord POST /interactions"]);
});
