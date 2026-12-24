import { beforeEach, expect, test } from "bun:test";
import type { Message } from "discord.js";
import { addRow, db, resetTicketTest, tracked } from "@/lib/tickets/test-support";

// An edit in a ticket channel is copied to the archive, except the bot's own
// posts in a ticket whose opener, or the one it was opened for, deleted their account.

const { archiveMessageUpdate } = await import("./archive");

function openTicket(openerId: string, formOwnerId: string | null) {
  tracked.ticket = { ticketId: "ticket-1", number: 1, channelId: "channel-1", openerId, formOwnerId, categorySlug: "general", imagesCopied: null, repliedTagNames: null };
  for (const id of ["card", "staff-reply"]) addRow("discord_ticket_messages", { ticket_id: "ticket-1", message_id: id, content: "" });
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
