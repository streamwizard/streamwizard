import { describe, expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { countCopiedImages, listArchivedMessageIds } from "./archive";
import { deleteTicketAttachments } from "./tickets";

// An account deletion removes the files of the member who goes: what they
// posted in any ticket, and what they added to the form of the tickets they
// opened, which the bot posted. Everyone else's files stay.

const GONE = "111";
const GONE_TOO = "112";
const NEIGHBOUR = "222";
const BOT = "999";

/** A client that gives at most 1000 rows to a query that doesn't ask for a page, like the real one. */
function cappedClient(messages: TestRow[]) {
  const client = createTestClient({ discord_ticket_messages: messages });
  const read = client.from.bind(client);
  return Object.assign(client, { from: () => read("discord_ticket_messages").select().limit(1000) });
}

/** In a ticket that `formOwner` opened, and that belongs to `opener` now. */
const message = (formOwner: string, author: string, key: string | null, opener = formOwner) => ({
  author_discord_id: author,
  author_is_bot: author === BOT,
  attachments: [{ name: "file.png", r2_key: key }],
  discord_tickets: { opener_discord_user_id: opener, form_discord_user_id: formOwner },
});

test("deletes the files they posted and the ones from their ticket forms, with either account, and no one else's", async () => {
  const client = createTestClient({
    discord_ticket_messages: [
      message(GONE, GONE, "their-post"),
      message(NEIGHBOUR, GONE, "their-post-elsewhere"),
      message(GONE, BOT, "their-form"),
      message(NEIGHBOUR, GONE_TOO, "their-other-account-post"),
      message(GONE_TOO, BOT, "their-other-account-form"),
      message(GONE, BOT, null),
      message(GONE, NEIGHBOUR, "staff-post"),
      message(NEIGHBOUR, BOT, "neighbour-form"),
      message(NEIGHBOUR, NEIGHBOUR, "neighbour-post"),
    ],
  });
  const deleted: string[] = [];
  const count = await deleteTicketAttachments(client, [GONE, GONE_TOO], async (key) => {
    deleted.push(key);
  });
  expect(deleted.sort()).toEqual([
    "their-form",
    "their-other-account-form",
    "their-other-account-post",
    "their-post",
    "their-post-elsewhere",
  ]);
  expect(count).toBe(5);
});

describe("a ticket that was handed over", () => {
  const FIRST = GONE;
  const NEXT = NEIGHBOUR;
  const deletedFor = async (accounts: string[]) => {
    const handedOver = [
      message(FIRST, BOT, "first-form", NEXT),
      message(FIRST, FIRST, "first-post", NEXT),
      message(FIRST, NEXT, "next-post", NEXT),
      message(FIRST, "333", "staff-post", NEXT),
    ];
    const deleted: string[] = [];
    await deleteTicketAttachments(createTestClient({ discord_ticket_messages: handedOver }), accounts, async (key) => void deleted.push(key));
    return deleted.sort();
  };

  test("the first opener takes the files of the form and their own posts along", async () => {
    expect(await deletedFor([FIRST])).toEqual(["first-form", "first-post"]);
  });

  test("the new opener takes only their own posts along", async () => {
    expect(await deletedFor([NEXT])).toEqual(["next-post"]);
  });

  test("with both gone only what staff posted is left, also when both are one account's", async () => {
    expect(await deletedFor([FIRST, NEXT])).toEqual(["first-form", "first-post", "next-post"]);
  });
});

describe("with more messages than one answer of the database holds", () => {
  const MANY = 2500;

  test("every file of the member who goes is deleted", async () => {
    const posts = Array.from({ length: MANY }, (_, n) => message(NEIGHBOUR, GONE, `post-${n}`));
    const forms = Array.from({ length: MANY }, (_, n) => message(GONE, BOT, `form-${n}`));
    const deleted = new Set<string>();
    await deleteTicketAttachments(cappedClient([...posts, ...forms]), [GONE], async (key) => void deleted.add(key));
    expect(deleted.size).toBe(2 * MANY);
  });

  test("a long ticket knows all its messages and saved images, so none is saved twice", async () => {
    const client = cappedClient(Array.from({ length: MANY }, (_, n) => ({ ...message(GONE, GONE, n % 500 ? null : `image-${n}`), ticket_id: "t1", message_id: String(n) })));
    expect((await listArchivedMessageIds(client, "t1")).size).toBe(MANY);
    expect(await countCopiedImages(client, "t1")).toBe(5);
  });
});
