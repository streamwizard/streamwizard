import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { GuildMember } from "discord.js";
import {
  addRow,
  addTicketConfig,
  db,
  discordError,
  fakeGuild,
  fakeMessage,
  reported,
  resetTicketTest,
  STAFF_ROLE,
  timeline,
  type FakeChannel,
} from "@/lib/tickets/test-support";

const { closeTicketChannel, closeTicketsOfDepartedMember } = await import("./close");

let guilds = 0;
let channel: FakeChannel;
let staff: GuildMember;

beforeEach(() => {
  resetTicketTest();
  const server = fakeGuild(`close-${++guilds}`);
  addTicketConfig(server.guild.id);
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
  channel = server.addChannel("ticket-channel");
  addRow("discord_tickets", {
    guild_id: server.guild.id,
    channel_id: channel.id,
    ticket_number: 1,
    subject: "Overlay is stuck",
    category: "bug",
    opener_discord_user_id: "opener",
  });
});

describe("closing a ticket", () => {
  test("closes it and deletes the channel", async () => {
    expect(await closeTicketChannel(channel.channel, staff)).toBe("closed");
    expect(db.discord_tickets).toMatchObject([{ status: "closed" }]);
    expect(channel.deleted).toBe(true);
  });

  test("says so in the channel when Discord won't delete it, and closing again finishes the job", async () => {
    channel.failOnce.delete = discordError(50013);
    expect(await closeTicketChannel(channel.channel, staff)).toBe("closed");
    expect(channel.deleted).toBe(false);
    expect(channel.sent.map((message) => message.content).join()).toContain("closed, but Discord didn't let me delete");
    expect(reported.map((report) => report.context)).toEqual(["discord-bot tickets: delete channel"]);

    channel.history.push(fakeMessage("late", staff, "2026-01-02T00:00:00.000Z"));
    expect(await closeTicketChannel(channel.channel, staff)).toBe("closed");
    expect(channel.deleted).toBe(true);
    // Written after the close: still saved. The ticket itself closed only once.
    expect(db.discord_ticket_messages).toMatchObject([{ message_id: "late" }]);
    expect(timeline.map((entry) => entry.type)).toEqual(["closed"]);
  });

  test("a second close while the first is finishing isn't an error", async () => {
    const results = await Promise.all([closeTicketChannel(channel.channel, staff), closeTicketChannel(channel.channel, staff)]);
    expect(results).toContain("closed");
    expect(channel.deleted).toBe(true);
    expect(timeline.map((entry) => entry.type)).toEqual(["closed"]);
    expect(reported).toEqual([]);
  });

  test("a channel that is already gone answers that the ticket was closed", async () => {
    await closeTicketChannel(channel.channel, staff);
    expect(await closeTicketChannel(channel.channel, staff)).toBe("already_closed");
    expect(reported).toEqual([]);
  });
});

describe("when the opener leaves a server that closes their tickets", () => {
  beforeEach(() => Object.assign(db.discord_ticket_settings![0]!, { close_on_member_leave: true }));
  const leave = () => closeTicketsOfDepartedMember(staff.guild, "opener");

  test("the conversation is saved and the ticket closed", async () => {
    channel.history.push(fakeMessage("last", staff, "2026-01-02T00:00:00.000Z"));
    await leave();
    expect(db.discord_ticket_messages).toMatchObject([{ message_id: "last" }]);
    expect(db.discord_tickets).toMatchObject([{ status: "closed", close_code: "member_left" }]);
    expect(channel.deleted).toBe(true);
  });

  test("a ticket whose channel couldn't be read stays open", async () => {
    spyOn(staff.guild.channels, "fetch").mockRejectedValueOnce(new Error("Discord is away"));
    await leave();
    expect(db.discord_tickets).toMatchObject([{ status: "open" }]);
    expect(reported.map((report) => report.context)).toEqual(["discord-bot tickets: transcript"]);
    expect(timeline).toEqual([]);
  });

  test("a ticket whose channel is gone is closed", async () => {
    channel.deleted = true;
    await leave();
    expect(db.discord_tickets).toMatchObject([{ status: "closed", close_code: "member_left" }]);
  });
});
