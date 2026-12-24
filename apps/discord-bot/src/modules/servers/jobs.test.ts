import { afterEach, beforeEach, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { outage, rowsOf } from "@/test/fake-database";

// What the bot does by itself, when it starts and from time to time: only in
// the servers where it may.

const client = await bot.startBot();
const { dropServerCaches } = await import("./sync-server");
const { reconcileOpenTickets } = await import("@/lib/tickets/transcript/reconcile");
const { startTicketSweeper, stopTicketSweeper } = await import("@/lib/tickets/automation/sweeper");
const { startAnnouncementScheduler, stopAnnouncementScheduler } = await import("@/lib/announcements/scheduler");
const { reconcileVoiceSessions } = await import("@/lib/activity/activity-tracker");
const { reconcileTempChannels } = await import("@/lib/voice/lifecycle");

const { idsIn, MEMBER_ID, OWN_SERVER } = bot;
const ACTIVE = "90000000000000002";
const ENDED = "90000000000000003";
const NOBODY = "90000000000000004";
const ALL = [OWN_SERVER, ACTIVE, ENDED, NOBODY];

beforeEach(() => {
  bot.resetBot();
  linkServer(ACTIVE);
  linkServer(ENDED, { has_plan: false });
  for (const id of ALL) {
    bot.inServer(id);
    fillServer(id);
    dropServerCaches(id);
  }
});
afterEach(async () => {
  await stopTicketSweeper();
  await stopAnnouncementScheduler();
});

/** The servers where something was sent to `path`. */
const sentIn = (path: (guildId: string) => string) => ALL.filter((id) => bot.sent.some((request) => request.path === path(id)));
const rowsWhere = (table: string, matches: (row: Record<string, unknown>) => boolean) => rowsOf(table).filter(matches).map((row) => row.guild_id);

test("tickets whose channel is gone are closed", async () => {
  for (const id of ALL) client.channels.cache.delete(idsIn(id).ticket);
  for (const id of ALL) client.guilds.cache.get(id)!.channels.cache.delete(idsIn(id).ticket);
  bot.discordAnswers.with = (method, path) => (method === "GET" && /^\/channels\/\d+05$/.test(path) ? Response.json({ code: 10003, message: "Unknown Channel" }, { status: 404 }) : null);
  await reconcileOpenTickets(client);
  await bot.settle();
  expect(rowsWhere("discord_tickets", (row) => row.status === "closed")).toEqual([OWN_SERVER, ACTIVE, ENDED]);
});

test("quiet tickets get their reminder", async () => {
  for (const row of rowsOf("discord_ticket_settings")) row.stale_after_hours = 1;
  for (const row of rowsOf("discord_tickets")) Object.assign(row, { stale_warned_at: null, last_message_at: null });
  startTicketSweeper(client);
  await bot.settle();
  expect(sentIn((id) => `/channels/${idsIn(id).ticket}/messages`)).toEqual([OWN_SERVER, ACTIVE, ENDED]);
});

test("announcements are staff's, for our own server", async () => {
  for (const id of ALL) {
    rowsOf("discord_announcements").push({ id: `announcement-${id}`, guild_id: id, channel_id: idsIn(id).general, status: "scheduled", scheduled_for: "2026-01-01T00:00:00.000Z", draft: null, published: null });
  }
  startAnnouncementScheduler(client);
  await bot.settle();
  expect(rowsWhere("discord_announcements", (row) => row.status !== "scheduled")).toEqual([OWN_SERVER]);
});

test("time in voice is only counted in our own server", async () => {
  for (const id of ALL) rowsOf("discord_voice_sessions").push({ id: `session-${id}`, guild_id: id, discord_user_id: MEMBER_ID, left_at: null, joined_at: "2026-01-01T00:00:00.000Z" });
  await reconcileVoiceSessions(client);
  expect(rowsWhere("discord_voice_sessions", (row) => row.left_at !== null)).toEqual([OWN_SERVER]);
});

test("somebody who waits in a lobby gets a channel", async () => {
  // They came in while the bot couldn't do anything about it.
  outage.of = () => true;
  for (const id of ALL) bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, MEMBER_ID, idsIn(id).lobby));
  await bot.settle();
  outage.of = null;
  bot.forgetTraces();
  await reconcileTempChannels(client);
  await bot.settle();
  expect(sentIn((id) => `/guilds/${id}/channels`)).toEqual([OWN_SERVER, ACTIVE]);
});
