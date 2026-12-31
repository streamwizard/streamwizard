import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { AttachmentBuilder, Guild } from "discord.js";
import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { addRow, addTicketConfig, db, fakeGuild, reported, resetTicketTest } from "@/lib/tickets/test-support";

const { getTicketConfig } = await import("@/lib/tickets/config");
const { buildTranscriptFiles, sendCloseDm } = await import("./close-dm");
const { env } = await import("@/lib/env");

let guilds = 0;
let guild: Guild;
let ticket: DiscordTicket;

const message = (id: string, content: string, deletedAt: string | null = null) =>
  addRow("discord_ticket_messages", {
    ticket_id: ticket.id,
    message_id: id,
    author_discord_id: "staff",
    author_name: "Bob",
    author_is_bot: false,
    content,
    embeds: [],
    attachments: [],
    created_at: "2026-09-18T10:00:00.000Z",
    edited_at: null,
    deleted_at: deletedAt,
    pinned: false,
  });

const SAVED = "https://cdn.example.com/discord-tickets/1/2/proof.png";
const withImage = (id: string) =>
  Object.assign(message(id, "Look at this"), { attachments: [{ id, name: "proof.png", size: 2048, content_type: "image/png", r2_key: "key", url: SAVED }] });

/** The message the opener gets when the ticket closes. */
async function closingDm(): Promise<{ content: string; files: AttachmentBuilder[] }> {
  const sent: { content: string; files: AttachmentBuilder[] }[] = [];
  Object.assign(guild.client.users, { fetch: async () => ({ send: async (dm: (typeof sent)[number]) => void sent.push(dm) }) });
  await sendCloseDm(guild, ticket);
  expect(reported).toEqual([]);
  expect(sent).toHaveLength(1);
  return sent[0]!;
}

const read = (file: AttachmentBuilder) => (file.attachment as Buffer).toString("utf8");

afterEach(() => {
  delete env.DISCORD_GUILD_ID;
});

beforeEach(() => {
  resetTicketTest();
  guild = fakeGuild(`close-dm-${++guilds}`).guild;
  addTicketConfig(guild.id, { dm_on_close: true });
  ticket = addRow("discord_tickets", {
    guild_id: guild.id,
    ticket_number: 1,
    subject: "Overlay is stuck",
    category: "bug",
    opener_discord_user_id: "opener",
    opener_name: "Alice",
    created_at: "2026-09-18T09:00:00.000Z",
    closed_at: "2026-09-18T11:00:00.000Z",
    closed_by_name: "Bob",
    close_reason: null,
    feedback_rating: null,
  }) as unknown as DiscordTicket;
  message("m1", "Try a reload");
  message("m2", "wrong channel, sorry", "2026-09-18T10:01:00.000Z");
});

test("a long closing text leaves room for the question that belongs to the rating buttons", async () => {
  Object.assign(db.discord_ticket_settings!.find((row) => row.guild_id === guild.id)!, { messages: { closeDm: "[ticket.close_reason]", feedbackPrompt: "How did we do?" } });
  ticket.close_reason = "x".repeat(2000);
  const { content } = await closingDm();
  expect(content).toHaveLength(2000);
  expect(content).toEndWith("x…\n\nHow did we do?");
});

test("nobody is looked up when the opener deleted their account", async () => {
  ticket.opener_discord_user_id = "deleted";
  const lookUp = mock(async () => {
    throw new Error("Invalid Form Body");
  });
  Object.assign(guild.client.users, { fetch: lookUp });
  await sendCloseDm(guild, ticket);
  expect(lookUp).not.toHaveBeenCalled();
  expect(reported).toEqual([]);
});

test("the member's copy by DM leaves out a message that was deleted", async () => {
  const { files } = await closingDm();
  const text = read(files[0]!);
  expect(text).toContain("Try a reload");
  expect(text).toContain("Messages: 1");
  expect(text).not.toContain("wrong channel");
});

test("the staff copy keeps it, marked as deleted", async () => {
  const [file] = await buildTranscriptFiles(guild, ticket, await getTicketConfig(guild.id), "staff");
  const text = read(file!);
  expect(text).toContain("Bob (deleted):");
  expect(text).toContain("wrong channel, sorry");
});

test("in our own server a saved image is a link in the text", async () => {
  withImage("m3");
  const files = await buildTranscriptFiles(guild, ticket, await getTicketConfig(guild.id), "staff");
  expect(files).toHaveLength(1);
  expect(read(files[0]!)).toContain(SAVED);
});

test("in a streamer's server neither the message nor the file names us or our storage", async () => {
  env.DISCORD_GUILD_ID = "our-own-server";
  ticket.closed_by_name = null;
  Object.assign(db.discord_ticket_settings![0]!, { messages: { closeDm: "Closed by [ticket.closed_by]" } });
  withImage("m3");
  const { content, files } = await closingDm();
  expect(content).toContain(`Closed by ${guild.name}`);
  expect(files).toHaveLength(1);
  const text = read(files[0]!);
  expect(text).toContain("attachment: proof.png (2 KB)");
  expect(content + text).not.toMatch(/streamwizard|https?:/i);
});

test("in a streamer's server staff get the images themselves, without the ones that can't be read", async () => {
  env.DISCORD_GUILD_ID = "our-own-server";
  withImage("m3");
  withImage("m4");
  const answers = [new Response("image"), new Response("gone", { status: 404 })];
  const storage = spyOn(globalThis, "fetch").mockImplementation((async () => answers.shift()!) as unknown as typeof fetch);
  try {
    const files = await buildTranscriptFiles(guild, ticket, await getTicketConfig(guild.id), "staff");
    expect(files.map(({ name }) => name)).toEqual(["ticket-0001.txt", "proof.png"]);
    expect(read(files[1]!)).toBe("image");
    expect(reported.map(({ context }) => context)).toEqual(["discord-bot tickets: transcript image"]);
  } finally {
    storage.mockRestore();
  }
});
