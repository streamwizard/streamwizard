import { expect, test } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import { deleteTicketAttachments } from "./tickets";

// An account deletion removes the files of the member who goes: what they
// posted in any ticket, and what they added to the form of their own tickets,
// which the bot posted. Everyone else's files stay.

const GONE = "111";
const NEIGHBOUR = "222";
const BOT = "999";

const message = (opener: string, author: string, key: string | null) => ({
  author_discord_id: author,
  author_is_bot: author === BOT,
  attachments: [{ name: "file.png", r2_key: key }],
  discord_tickets: { opener_discord_user_id: opener },
});

test("deletes the files they posted and the ones from their ticket forms, and no one else's", async () => {
  const client = createTestClient({
    discord_ticket_messages: [
      message(GONE, GONE, "their-post"),
      message(NEIGHBOUR, GONE, "their-post-elsewhere"),
      message(GONE, BOT, "their-form"),
      message(GONE, BOT, null),
      message(GONE, NEIGHBOUR, "staff-post"),
      message(NEIGHBOUR, BOT, "neighbour-form"),
      message(NEIGHBOUR, NEIGHBOUR, "neighbour-post"),
    ],
  });
  const deleted: string[] = [];
  const count = await deleteTicketAttachments(client, GONE, async (key) => {
    deleted.push(key);
  });
  expect(deleted.sort()).toEqual(["their-form", "their-post", "their-post-elsewhere"]);
  expect(count).toBe(3);
});
