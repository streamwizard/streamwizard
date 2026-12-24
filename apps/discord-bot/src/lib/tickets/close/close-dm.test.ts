import { beforeEach, expect, test } from "bun:test";
import type { AttachmentBuilder, Guild } from "discord.js";
import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { addRow, addTicketConfig, fakeGuild, reported, resetTicketTest } from "@/lib/tickets/test-support";

const { getTicketConfig } = await import("@/lib/tickets/config");
const { buildTranscriptFile, sendCloseDm } = await import("./close-dm");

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

const read = (file: AttachmentBuilder) => (file.attachment as Buffer).toString("utf8");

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

test("the member's copy by DM leaves out a message that was deleted", async () => {
  const sent: { files: AttachmentBuilder[] }[] = [];
  Object.assign(guild.client.users, { fetch: async () => ({ send: async (dm: { files: AttachmentBuilder[] }) => void sent.push(dm) }) });
  await sendCloseDm(guild, ticket);

  expect(reported).toEqual([]);
  expect(sent).toHaveLength(1);
  const text = read(sent[0]!.files[0]!);
  expect(text).toContain("Try a reload");
  expect(text).toContain("Messages: 1");
  expect(text).not.toContain("wrong channel");
});

test("the staff copy keeps it, marked as deleted", async () => {
  const text = read(await buildTranscriptFile(guild, ticket, await getTicketConfig(guild.id), "staff"));
  expect(text).toContain("Bob (deleted):");
  expect(text).toContain("wrong channel, sorry");
});
