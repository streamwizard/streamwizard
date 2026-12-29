import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ButtonInteraction, GuildMember } from "discord.js";
import {
  addRow,
  addTicketConfig,
  db,
  discordError,
  fakeGuild,
  failure,
  fakeMessage,
  reported,
  resetTicketTest,
  STAFF_ROLE,
  timeline,
  type FakeChannel,
} from "@/lib/tickets/test-support";

const { CLOSE_RESULT_MESSAGES, closeTicketChannel, closeTicketsOfDepartedMember, handleCloseButton, handleCloseConfirm } = await import("./close");
const { TICKET_IDS } = await import("@/lib/tickets/ids");

let guilds = 0;
let channel: FakeChannel;
let staff: GuildMember;
let opener: GuildMember;
let visitor: GuildMember;

beforeEach(() => {
  resetTicketTest();
  const server = fakeGuild(`close-${++guilds}`);
  addTicketConfig(server.guild.id);
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
  opener = server.addMember("opener");
  visitor = server.addMember("visitor");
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

describe("a conversation that can't be saved", () => {
  beforeEach(() => {
    channel.history.push(fakeMessage("last", staff, "2026-01-02T00:00:00.000Z"));
    failure.of = (name) => (name === "discord_ticket_messages" || name === "archive_ticket_message" ? new Error("db down") : null);
  });
  const isStillOpen = () => {
    expect(db.discord_tickets).toMatchObject([{ status: "open" }]);
    expect(channel.deleted).toBe(false);
    expect(timeline).toEqual([]);
    expect(reported.map((report) => report.context)).toContain("discord-bot tickets: transcript");
  };

  test("leaves the ticket and its channel open, and closing again works", async () => {
    expect(await closeTicketChannel(channel.channel, staff)).toBe("transcript_failed");
    isStillOpen();

    failure.of = null;
    expect(await closeTicketChannel(channel.channel, staff)).toBe("closed");
    expect(db.discord_ticket_messages).toMatchObject([{ message_id: "last" }]);
    expect(channel.deleted).toBe(true);
  });

  test("keeps the ticket open too when the opener left", async () => {
    Object.assign(db.discord_ticket_settings![0]!, { close_on_member_leave: true });
    await closeTicketsOfDepartedMember(staff.guild, "opener");
    isStillOpen();
  });

  test("is told to whoever pressed the button", async () => {
    expect((await press(handleCloseConfirm, staff)).at(-1)?.content).toBe(CLOSE_RESULT_MESSAGES.transcript_failed);
    isStillOpen();
  });
});

type Answer = { content?: string; components?: { toJSON(): { components: { custom_id?: string }[] } }[] };

/** Somebody presses a button in the ticket's channel. Answers what they got to see, in order. */
async function press(handle: (interaction: ButtonInteraction) => Promise<void>, member: GuildMember): Promise<Answer[]> {
  const seen: Answer[] = [];
  const show = async (answer: Answer) => void seen.push(answer);
  await handle({
    inCachedGuild: () => true,
    isButton: () => true,
    member,
    channelId: channel.id,
    channel: channel.channel,
    reply: show,
    update: show,
    editReply: show,
  } as unknown as ButtonInteraction);
  return seen;
}
const buttonsIn = (answer: Answer | undefined) => (answer?.components ?? []).flatMap((row) => row.toJSON().components.map((one) => one.custom_id));

describe("who may close a ticket", () => {
  test.each<[mode: string, who: "staff" | "opener" | "visitor", may: boolean]>([
    ["staff_only", "staff", true],
    ["staff_only", "opener", false],
    ["staff_only", "visitor", false],
    ["request", "staff", true],
    ["request", "opener", false],
    ["request", "visitor", false],
    ["either", "staff", true],
    ["either", "opener", true],
    ["either", "visitor", false],
  ])("%s: %s, %p", async (mode, who, may) => {
    Object.assign(db.discord_ticket_settings![0]!, { close_mode: mode });
    const member = { staff, opener, visitor }[who];

    const [asked] = await press(handleCloseButton, member);
    if (may) expect(buttonsIn(asked)).toContain(TICKET_IDS.closeConfirm);
    else expect(asked?.content).toStartWith("Only staff can close tickets.");
    // Under "request" the opener gets the button to ask for it, and nobody else does.
    expect(buttonsIn(asked).includes(TICKET_IDS.closeRequest)).toBe(mode === "request" && who === "opener");

    // The confirm button checks it again.
    await press(handleCloseConfirm, member);
    expect(db.discord_tickets).toMatchObject([{ status: may ? "closed" : "open" }]);
    expect(channel.deleted).toBe(may);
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
