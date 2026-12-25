import { beforeEach, expect, test } from "bun:test";
import type { Message } from "discord.js";
import { addRow, addTicketConfig, db, fakeGuild, fakeMessage, resetTicketTest, tracked } from "@/lib/tickets/test-support";

// An edit in a ticket channel is copied to the archive, except the bot's own
// posts in a ticket whose opener, or the one it was opened for, deleted their account.

const { archiveMessageUpdate } = await import("./archive");
const { closeTicketChannel } = await import("@/lib/tickets/close/close");

function openTicket(openerId: string, formOwnerId: string | null) {
  addRow("discord_tickets", { id: "ticket-1", channel_id: "channel-1", opener_discord_user_id: openerId, form_discord_user_id: formOwnerId });
  tracked.ticket = { ticketId: "ticket-1", number: 1, channelId: "channel-1", openerId, formOwnerId, categorySlug: "general", imagesCopied: null, repliedTagNames: null };
  for (const id of ["card", "staff-reply"]) addRow("discord_ticket_messages", { ticket_id: "ticket-1", message_id: id, author_discord_id: id === "card" ? "bot" : "staff", content: "" });
}

const edit = (id: string, bot: boolean) =>
  archiveMessageUpdate({
    id,
    guildId: "guild-1",
    channelId: "channel-1",
    partial: false,
    author: { id: bot ? "bot" : "staff", bot },
    content: "edited",
    embeds: [],
    editedAt: null,
    pinned: false,
  } as unknown as Message);

const contents = () => Object.fromEntries(db.discord_ticket_messages!.map((row) => [row.message_id, row.content]));

beforeEach(resetTicketTest);

test("copies an edited ticket card to the archive", async () => {
  openTicket("111", "111");
  await edit("card", true);
  expect(contents()).toEqual({ card: "edited", "staff-reply": "" });
});

test("doesn't copy the card again once the opener deleted their account, and still copies a staff edit", async () => {
  openTicket("deleted", null);
  await edit("card", true);
  await edit("staff-reply", false);
  expect(contents()).toEqual({ card: "", "staff-reply": "edited" });
});

test("a ticket that was handed over: copies the card while both are there, and no more once either deleted their account", async () => {
  openTicket("222", "111");
  await edit("card", true);
  expect(contents()).toMatchObject({ card: "edited" });

  for (const [openerId, formOwnerId] of [["222", null], ["deleted", "111"]] as const) {
    resetTicketTest();
    openTicket(openerId, formOwnerId);
    await edit("card", true);
    expect(contents()).toMatchObject({ card: "" });
  }
});

test("doesn't copy the card when one of them deleted their account a moment ago", async () => {
  for (const gone of [{ form_discord_user_id: null }, { opener_discord_user_id: "deleted" }]) {
    resetTicketTest();
    openTicket("222", "111");
    Object.assign(db.discord_tickets![0]!, gone);
    await edit("card", true);
    expect(contents()).toMatchObject({ card: "" });
  }
});

test("doesn't copy a message again once whoever wrote it deleted their account", async () => {
  openTicket("222", "222");
  // What the deletion leaves: the row, without the author and the text.
  db.discord_ticket_messages!.find((row) => row.message_id === "staff-reply")!.author_discord_id = null;
  await edit("staff-reply", false);
  expect(contents()).toMatchObject({ "staff-reply": "" });
});

test("a close doesn't save a card the archive missed once whoever filled in the form deleted their account", async () => {
  for (const [formOwnerId, saved] of [["opener", ["card", "post"]], [null, ["post"]]] as const) {
    resetTicketTest();
    const server = fakeGuild(`missed-card-${formOwnerId}`);
    addTicketConfig(server.guild.id);
    const opener = server.addMember("opener");
    const channel = server.addChannel("ticket-channel");
    addRow("discord_tickets", { guild_id: server.guild.id, channel_id: channel.id, ticket_number: 1, category: "bug", opener_discord_user_id: opener.id, form_discord_user_id: formOwnerId });
    const card = fakeMessage("card", opener, "2026-01-02T00:00:00.000Z");
    channel.history.push(Object.assign(card, { author: { ...card.author, id: "bot", bot: true } }), fakeMessage("post", opener, "2026-01-02T00:01:00.000Z"));

    expect(await closeTicketChannel(channel.channel, opener)).toBe("closed");
    expect(db.discord_ticket_messages!.map((row) => row.message_id).sort()).toEqual([...saved]);
  }
});
