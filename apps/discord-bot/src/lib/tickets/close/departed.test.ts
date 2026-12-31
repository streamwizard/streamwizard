import { beforeAll, beforeEach, expect, test } from "bun:test";
import type { Client } from "discord.js";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { fillServer, linkServer } from "@/test/fill-server";

// Who opened a ticket and left while the bot was away: Discord never tells that.

const SERVER = "10000000000000005";
let client: Client<true>;

const { invalidateTicketConfig } = await import("@/lib/tickets/config");
const { reconcileOpenTickets } = await import("@/lib/tickets/transcript/reconcile");
const { dropServerAccess } = await import("@/modules/servers/access");

const ticket = () => rowsOf("discord_tickets")[0]!;
const settings = () => rowsOf("discord_ticket_settings")[0]!;
const channelDeleted = () => bot.sent.some(({ method, path }) => method === "DELETE" && path.startsWith(`/channels/${bot.idsIn(SERVER).ticket}`));

/** The bot starts again, and remembers nobody. */
async function restart(): Promise<void> {
  client.guilds.cache.get(SERVER)!.members.cache.clear();
  await reconcileOpenTickets(client);
  await bot.settle();
}

beforeAll(async () => {
  client = await bot.startBot();
});
beforeEach(async () => {
  await bot.settle();
  bot.resetBot();
  dropServerAccess(SERVER);
  invalidateTicketConfig(SERVER);
  bot.inServer(SERVER);
  linkServer(SERVER);
  fillServer(SERVER);
  await bot.settle();
  bot.forgetTraces();
});

test("their ticket closes after a restart", async () => {
  bot.servers.get(SERVER)!.members.delete(bot.MEMBER_ID);
  await restart();
  expect(ticket()).toMatchObject({ status: "closed", close_code: "member_left" });
  expect(channelDeleted()).toBe(true);
  expect(bot.reported).toEqual([]);
});

test("their ticket closes when the server is back after an outage", async () => {
  bot.gateway("GUILD_DELETE", { id: SERVER, unavailable: true });
  bot.servers.get(SERVER)!.members.delete(bot.MEMBER_ID);
  bot.gateway("GUILD_CREATE", { ...bot.serverPayload(SERVER), unavailable: false });
  await bot.settle();
  expect(ticket()).toMatchObject({ status: "closed", close_code: "member_left" });
});

test("a ticket stays open while its opener is still there", async () => {
  await restart();
  expect(ticket().status).toBe("open");
});

test("a ticket stays open where the server didn't ask for this", async () => {
  settings().close_on_member_leave = false;
  bot.servers.get(SERVER)!.members.delete(bot.MEMBER_ID);
  await restart();
  expect(ticket().status).toBe("open");
});

test("a ticket stays open when Discord couldn't say who left", async () => {
  bot.servers.get(SERVER)!.members.delete(bot.MEMBER_ID);
  bot.discordAnswers.with = (method, path) =>
    method === "GET" && path.endsWith(`/members/${bot.MEMBER_ID}`) ? Response.json({ code: 0, message: "Unauthorized" }, { status: 403 }) : null;
  await restart();
  expect(ticket().status).toBe("open");
  expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot tickets: look for the opener"]);
});

test("a ticket whose opener deleted their data stays open", async () => {
  ticket().opener_discord_user_id = "deleted";
  await restart();
  expect(ticket().status).toBe("open");
  expect(bot.reported).toEqual([]);
});
