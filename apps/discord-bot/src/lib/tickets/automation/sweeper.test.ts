import { beforeEach, describe, expect, test } from "bun:test";
import type { GuildMember } from "discord.js";
import {
  addRow,
  addTicketConfig,
  BOT_ID,
  db,
  discordError,
  fakeGuild,
  fakeMessage,
  reported,
  resetTicketTest,
  STAFF_ROLE,
  timeline,
  type FakeChannel,
  type FakeGuild,
} from "@/lib/tickets/test-support";

const { sweepGuildTickets } = await import("./sweeper");

const NOW = new Date("2026-06-10T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

let guilds = 0;
let server: FakeGuild;
let channel: FakeChannel;
let opener: GuildMember;
let staff: GuildMember;

/** An open ticket in a server that reminds after 48 quiet hours and closes 24 hours later. */
function setUp(ticket: Record<string, unknown>): void {
  server = fakeGuild(`sweep-${++guilds}`);
  addTicketConfig(server.guild.id, { stale_after_hours: 48, auto_close_after_hours: 24 });
  opener = server.addMember("opener");
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
  channel = server.addChannel("ticket-channel");
  addRow("discord_tickets", {
    guild_id: server.guild.id,
    channel_id: channel.id,
    ticket_number: 1,
    subject: "Overlay is stuck",
    category: "bug",
    opener_discord_user_id: opener.id,
    opener_name: "Opener",
    created_at: hoursAgo(100),
    ...ticket,
  });
}

const ticket = () => db.discord_tickets![0]!;

beforeEach(resetTicketTest);

describe("closing a quiet ticket", () => {
  const REMINDED = { last_message_at: hoursAgo(90), stale_warned_at: hoursAgo(25) };

  test("closes when nobody answered the reminder", async () => {
    setUp(REMINDED);
    channel.history.push(fakeMessage("m1", opener, hoursAgo(90)));
    expect(await sweepGuildTickets(server.guild, NOW)).toMatchObject({ closed: 1 });
    expect(ticket()).toMatchObject({ status: "closed", close_code: "inactivity" });
    expect(channel.deleted).toBe(true);
  });

  test("stays open when the reply is only in the channel", async () => {
    setUp(REMINDED);
    channel.history.push(fakeMessage("m1", opener, hoursAgo(90)), fakeMessage("m2", opener, hoursAgo(3)));
    expect(await sweepGuildTickets(server.guild, NOW)).toMatchObject({ closed: 0 });
    expect(ticket()).toMatchObject({
      status: "open",
      last_message_at: hoursAgo(3),
      last_message_by_staff: false,
      stale_warned_at: null,
    });
    expect(channel.deleted).toBe(false);
    expect(db.discord_ticket_messages!.map((row) => row.message_id)).toEqual(["m1", "m2"]);
  });

  test("a staff reply found later counts as staff's", async () => {
    setUp(REMINDED);
    channel.history.push(fakeMessage("m1", staff, hoursAgo(3)));
    await sweepGuildTickets(server.guild, NOW);
    expect(ticket()).toMatchObject({ status: "open", last_message_by_staff: true, first_response_at: hoursAgo(3) });
  });

  test("bot, webhook and system messages don't keep it open, and are still saved", async () => {
    setUp(REMINDED);
    const bot = await server.guild.members.fetch(BOT_ID);
    channel.history.push(
      fakeMessage("m1", bot, hoursAgo(3)),
      fakeMessage("m2", opener, hoursAgo(3), { webhookId: "hook" }),
      fakeMessage("m3", opener, hoursAgo(3), { system: true }),
    );
    expect(await sweepGuildTickets(server.guild, NOW)).toMatchObject({ closed: 1 });
    expect(db.discord_ticket_messages).toHaveLength(3);
  });
});

describe("the reminder", () => {
  const QUIET = { last_message_at: hoursAgo(50) };

  test("is posted once", async () => {
    setUp(QUIET);
    await sweepGuildTickets(server.guild, NOW);
    await sweepGuildTickets(server.guild, NOW);
    expect(channel.sent).toHaveLength(1);
    expect(ticket().stale_warned_at).not.toBeNull();
    expect(timeline.map((entry) => entry.type)).toEqual(["stale_warned"]);
  });

  test("is tried again when it couldn't be posted", async () => {
    setUp(QUIET);
    channel.failOnce.send = discordError(50013);
    await sweepGuildTickets(server.guild, NOW);
    expect(ticket().stale_warned_at).toBeNull();
    expect(reported.map((report) => report.context)).toEqual(["discord-bot tickets: stale warning"]);

    await sweepGuildTickets(server.guild, NOW);
    expect(channel.sent).toHaveLength(1);
    expect(ticket().stale_warned_at).not.toBeNull();
  });

  test("is tried again when the channel couldn't be read", async () => {
    setUp(QUIET);
    const { fetch } = server.guild.channels;
    server.guild.channels.fetch = (async () => {
      throw new Error("Discord is down");
    }) as typeof fetch;
    await sweepGuildTickets(server.guild, NOW);
    expect(ticket().stale_warned_at).toBeNull();
    expect(reported).toHaveLength(1);
  });

  test("isn't tried again for a channel that is gone", async () => {
    setUp(QUIET);
    channel.deleted = true;
    await sweepGuildTickets(server.guild, NOW);
    expect(ticket().stale_warned_at).not.toBeNull();
    expect(reported).toEqual([]);
  });
});
