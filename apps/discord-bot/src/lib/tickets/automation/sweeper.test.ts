import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { GuildMember } from "discord.js";
import {
  addRow,
  addTicketConfig,
  BOT_ID,
  db,
  discordError,
  failure,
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
const { invalidateTicketConfig } = await import("@/lib/tickets/config");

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
  const REMINDED = { last_message_at: hoursAgo(90), stale_warned_at: hoursAgo(25), stale_closes_at: hoursAgo(1) };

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

  test("stays open when they answer while the bot is closing it", async () => {
    setUp(REMINDED);
    channel.history.push(fakeMessage("m1", opener, hoursAgo(90)));
    const { fetch } = server.guild.members;
    server.guild.members.fetch = ((id: string) => {
      Object.assign(ticket(), { last_message_at: NOW.toISOString(), stale_warned_at: null });
      return fetch(id);
    }) as typeof fetch;
    expect(await sweepGuildTickets(server.guild, NOW)).toMatchObject({ closed: 0 });
    expect(channel.deleted).toBe(false);
  });

  test("stays open when closing is switched off while the bot is at it", async () => {
    setUp(REMINDED);
    const { messages } = channel.channel;
    const { fetch } = messages;
    messages.fetch = ((options: never) => {
      Object.assign(db.discord_ticket_settings![0]!, { auto_close_after_hours: null });
      invalidateTicketConfig(server.guild.id);
      return fetch.call(messages, options);
    }) as typeof fetch;
    expect(await sweepGuildTickets(server.guild, NOW)).toMatchObject({ closed: 0 });
    expect(ticket().status).toBe("open");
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

  const save = (patch: Record<string, unknown>) => {
    Object.assign(db.discord_ticket_settings![0]!, patch);
    invalidateTicketConfig(server.guild.id);
  };
  const said = () => channel.sent.map(({ content }) => content);
  const at = (hours: number) => {
    setSystemTime(NOW.getTime() + hours * 60 * 60 * 1000);
    return sweepGuildTickets(server.guild);
  };
  afterEach(() => void setSystemTime());

  test("says it again before a ticket closes, when closing was off the first time", async () => {
    setUp(QUIET);
    save({ auto_close_after_hours: null, messages: { staleWarning: "Still there?", closingSoon: "Closes in [close.hours] hours." } });
    await at(0);
    save({ auto_close_after_hours: 24 });
    expect(await at(500)).toMatchObject({ warned: 1, closed: 0 });
    expect(await at(523)).toMatchObject({ warned: 0, closed: 0 });
    expect(said()).toEqual(["Still there?", "Closes in 24 hours."]);
    expect(await at(524)).toMatchObject({ closed: 1 });
  });

  test("keeps its word when the time to close is made shorter, and the reason names the real time", async () => {
    setUp(QUIET);
    save({ auto_close_after_hours: 72, messages: { autoClosed: "Quiet for [close.hours] hours after the reminder." } });
    await at(0);
    save({ auto_close_after_hours: 24 });
    expect(await at(71)).toMatchObject({ closed: 0 });
    expect(await at(72)).toMatchObject({ closed: 1 });
    expect(ticket().close_reason).toBe("Quiet for 72 hours after the reminder.");
  });

  test("a second one that couldn't be posted is tried again, and a reply stops it", async () => {
    setUp({ last_message_at: hoursAgo(90), stale_warned_at: hoursAgo(25) });
    channel.failOnce.send = discordError(50013);
    expect(await at(0)).toMatchObject({ warned: 0, closed: 0 });
    expect(ticket()).toMatchObject({ stale_warned_at: null, stale_closes_at: null });
    Object.assign(ticket(), { last_message_at: NOW.toISOString() });
    expect(await at(1)).toMatchObject({ warned: 0, closed: 0 });
  });

  test("counts only once Discord has it, also when the bot stops halfway", async () => {
    setUp(QUIET);
    const { send } = channel.channel;
    await new Promise<void>((stopped) => {
      channel.channel.send = (() => new Promise(() => stopped())) as typeof send;
      void at(0);
    });
    channel.channel.send = send;
    expect(await at(25)).toMatchObject({ warned: 1, closed: 0 });
    expect(await at(48)).toMatchObject({ closed: 0 });
    expect(await at(49)).toMatchObject({ closed: 1 });
  });

  test("counts only once Discord has it, also when giving it back fails", async () => {
    setUp(QUIET);
    channel.failOnce.send = discordError(50013);
    let writes = 0;
    failure.of = (name, action) => (name === "discord_tickets" && action === "update" && ++writes === 2 ? new Error("database is down") : null);
    await at(0);
    failure.of = null;
    expect(await at(25)).toMatchObject({ warned: 1, closed: 0 });
  });

  test("goes out for a ticket whose opener deleted their account, without a ping, and the ticket closes", async () => {
    setUp({ ...QUIET, opener_discord_user_id: "deleted", opener_name: "Deleted user" });
    save({ messages: { closingSoon: "[member.mention], still there? Closes in [close.hours] hours." } });
    // Discord only takes ids in the list of who gets a ping.
    const { send } = channel.channel;
    channel.channel.send = (async (message: { allowedMentions: { users: string[] } }) => {
      if (message.allowedMentions.users.includes("deleted")) throw discordError(50035);
      return send.call(channel.channel, message);
    }) as typeof send;
    expect(await at(0)).toMatchObject({ warned: 1 });
    expect(said()).toEqual(["Deleted user, still there? Closes in 24 hours."]);
    expect(await at(24)).toMatchObject({ closed: 1 });
    expect(reported).toEqual([]);
  });

  test("isn't tried again for a channel that is gone", async () => {
    setUp(QUIET);
    channel.deleted = true;
    await sweepGuildTickets(server.guild, NOW);
    expect(ticket().stale_warned_at).not.toBeNull();
    expect(reported).toEqual([]);
  });
});
