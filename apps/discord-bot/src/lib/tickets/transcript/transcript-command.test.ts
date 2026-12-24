import { beforeEach, expect, test } from "bun:test";
import type { AttachmentBuilder, ChatInputCommandInteraction, GuildMember } from "discord.js";
import { addRow, addTicketConfig, fakeGuild, resetTicketTest, STAFF_ROLE, type FakeGuild } from "@/lib/tickets/test-support";

const { sendTranscript } = await import("./transcript-command");

let guilds = 0;
let server: FakeGuild;
let staff: GuildMember;

/** A ticket that closed, so its channel is gone. */
const closedTicket = (guildId: string, number: number, patch: Record<string, unknown> = {}) =>
  addRow("discord_tickets", {
    guild_id: guildId,
    ticket_number: number,
    channel_id: `${guildId}-gone-${number}`,
    status: "closed",
    subject: `Subject ${number}`,
    category: "bug",
    opener_discord_user_id: "opener",
    opener_name: "Alice",
    closed_at: "2026-09-18T11:00:00.000Z",
    closed_by_name: "Bob",
    close_reason: null,
    transcript_purged_at: null,
    ...patch,
  });

interface Answer {
  content: string;
  text: string | null;
}

/** Somebody uses `/ticket transcript` in a channel that isn't a ticket. */
async function ask(member: GuildMember, number: number | null): Promise<Answer> {
  let answer: Answer | null = null;
  const say = async ({ content, files }: { content: string; files?: AttachmentBuilder[] }) => {
    answer = { content, text: files ? String(files[0]!.attachment) : null };
  };
  const interaction = {
    guild: server.guild,
    guildId: server.guild.id,
    channel: server.addChannel("general").channel,
    member,
    user: member.user,
    options: { getInteger: () => number },
    reply: say,
    editReply: say,
    deferReply: async () => {},
  };
  await sendTranscript(interaction as unknown as ChatInputCommandInteraction<"cached">);
  return answer!;
}

beforeEach(() => {
  resetTicketTest();
  server = fakeGuild(`transcript-${++guilds}`);
  addTicketConfig(server.guild.id);
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
});

test("staff read a ticket that closed, by its number", async () => {
  closedTicket(server.guild.id, 7);
  expect((await ask(staff, 7)).text).toContain("Subject: Subject 7");
});

test("a number only counts in the server it is asked in", async () => {
  closedTicket("another-server", 7);
  expect(await ask(staff, 7)).toEqual({ content: "There's no ticket #0007 in this server.", text: null });
});

test("of members only the opener gets it", async () => {
  closedTicket(server.guild.id, 7);
  expect((await ask(server.addMember("somebody"), 7)).text).toBeNull();
  expect((await ask(server.addMember("opener"), 7)).text).toContain("Subject 7");
});

test("says so when the conversation is deleted by now", async () => {
  closedTicket(server.guild.id, 7, { transcript_purged_at: "2027-09-18T04:17:00.000Z" });
  const { content, text } = await ask(staff, 7);
  expect(text).toBeNull();
  expect(content).toContain("deleted a year after");
});

test("without a number it is about the channel it is used in", async () => {
  closedTicket(server.guild.id, 7);
  expect((await ask(staff, null)).content).toBe("This channel isn't a tracked ticket.");
});
