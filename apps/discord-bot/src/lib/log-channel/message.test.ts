import { describe, expect, test } from "bun:test";
import { MessagePayload, type Message, type MessageCreateOptions, type SendableChannels } from "discord.js";
import type { PlatformEvent } from "@repo/supabase/queries/platform/events";
import { sendLogMessage } from "./message";

// What Discord receives. The options go through discord.js's own
// MessagePayload, the last step before the request, so these tests read the
// JSON body and not our idea of it.

const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const COMMENT = "cccccccc-0000-4000-8000-000000000003";
const LEE = "123456789012345678";
const SAM = "223456789012345678";
const STRANGER = "323456789012345678";
const ROLE = "423456789012345678";
const ADMIN_URL = "https://admin.example/";

async function sent(event_type: string, payload: PlatformEvent["payload"], adminUrl: string | undefined = ADMIN_URL) {
  let options: MessageCreateOptions | undefined;
  const channel = {
    client: { options: {} },
    send: async (given: MessageCreateOptions) => {
      options = given;
      return { id: "1" } as Message;
    },
  } as unknown as SendableChannels;
  const event: PlatformEvent = {
    id: 42,
    event_type,
    payload,
    actor_user_id: null,
    subject_user_id: null,
    created_at: "2026-12-22T12:00:00.000Z",
    status: "pending",
    attempts: 1,
    next_attempt_at: "2026-12-22T12:00:00.000Z",
    locked_until: null,
    delivered_at: null,
    discord_message_id: null,
    last_error: null,
  };
  await sendLogMessage(channel, event, adminUrl);
  const body = MessagePayload.create(channel as never, options!).resolveBody().body as Record<string, unknown>;
  // As the request sends it.
  return JSON.parse(JSON.stringify(body)) as {
    content?: string;
    embeds: { description?: string; fields?: { name: string; value: string }[] }[];
    components?: { components: { type: number; style: number; label: string; url: string }[] }[];
    allowed_mentions: { parse: string[]; users?: string[]; roles?: string[] };
    nonce: string;
    enforce_nonce: boolean;
  };
}

const comment = {
  content_id: POST,
  content_type: "guide",
  title: "Set up OBS",
  slug: "set-up-obs",
  comment_id: COMMENT,
  reply: false,
  section: "Audio",
  excerpt: "Is this still true?",
  mention_discord_ids: [] as unknown[],
  actor_twitch_username: "lee",
};

describe("a comment", () => {
  test("says who, where and what, with a button to it", async () => {
    const message = await sent("content.commented", comment as never);
    expect(message.embeds[0]!.description).toBe("**lee** commented on the guide **Set up OBS**.");
    expect(message.embeds[0]!.fields).toMatchObject([
      { name: "Section", value: "Audio" },
      { name: "Comment", value: "> Is this still true?" },
    ]);
    expect(message.components![0]!.components).toMatchObject([
      { style: 5, label: "Open the comment", url: `https://admin.example/content/${POST}?comment=${COMMENT}` },
    ]);
    expect(message).toMatchObject({ nonce: "42", enforce_nonce: true });
  });

  test("quotes the text it is about, exactly as it is written", async () => {
    const quoted = async (text: string) => {
      const { embeds } = await sent("content.commented", { ...comment, quote: text } as never);
      expect(embeds[0]!.fields!.map((one) => one.name)).toEqual(["Section", "Quoted text", "Comment"]);
      return embeds[0]!.fields![1]!.value;
    };
    expect(await quoted("Open OBS.\nThen wait.")).toBe("> Open OBS.\n> Then wait.");
    expect(await quoted(`**Bold** \`code\` ||x|| [here](https://a.test) <@${STRANGER}> <https://a.test>`)).toBe(
      `> \\*\\*Bold\\*\\* \\\`code\\\` \\|\\|x\\|\\| \\[here](https://a.test) \\<@${STRANGER}> \\<https://a.test>`,
    );
    expect(await quoted("# Title\n- one\n1. two\n> three\n```\nfour")).toBe(
      "> \\# Title\n> \\- one\n> 1\\. two\n> > three\n> \\`\\`\\`\n> four",
    );
    // The most the database puts in, with every character escaped.
    expect((await quoted(`${"*\n".repeat(100)}…`)).length).toBeLessThan(1024);
  });

  test("without a mention it notifies nobody", async () => {
    const message = await sent("content.commented", comment as never);
    expect(message.content).toBeUndefined();
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
  });

  test("notifies the admins the database listed, in the message text, and only them", async () => {
    const message = await sent("content.commented", { ...comment, mention_discord_ids: [LEE, SAM, LEE] } as never);
    expect(message.content).toBe(`<@${LEE}> <@${SAM}> You're mentioned in a comment.`);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [LEE, SAM] });
  });

  test("whatever is written in it, it notifies nobody else", async () => {
    const shout = `@everyone @here <@${STRANGER}> <@!${STRANGER}> <@&${ROLE}>`;
    const message = await sent("content.commented", {
      ...comment,
      title: shout,
      section: shout,
      quote: shout,
      excerpt: shout,
      actor_twitch_username: shout,
      mention_discord_ids: [LEE],
    } as never);
    // The text Discord looks for mentions in has none of it.
    expect(message.content).toBe(`<@${LEE}> You're mentioned in a comment.`);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [LEE] });
  });

  test("anything but a Discord id in the list is dropped", async () => {
    const message = await sent("content.commented", {
      ...comment,
      mention_discord_ids: ["@everyone", "everyone", `&${ROLE}`, `${LEE}> @everyone <@${LEE}`, 5, null, SAM],
    } as never);
    expect(message.content).toBe(`<@${SAM}> You're mentioned in a comment.`);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [SAM] });
  });

  test("a very long list still fits in a message", async () => {
    const ids = Array.from({ length: 150 }, (_, n) => String(10n ** 19n + BigInt(n)));
    const message = await sent("content.commented", { ...comment, mention_discord_ids: ids } as never);
    expect(message.content!.length).toBeLessThanOrEqual(2000);
    expect(message.allowed_mentions.users!.length).toBeLessThanOrEqual(100);
  });

  test("no button without a usable address or ids", async () => {
    expect((await sent("content.commented", comment as never, "http://localhost:3001")).components).toBeUndefined();
    expect((await sent("content.commented", { ...comment, comment_id: "x" } as never)).components).toBeUndefined();
  });
});

describe("a review", () => {
  const review = { ...comment, state: "requested" };

  test("says what is asked and links the post", async () => {
    const message = await sent("content.review_changed", review as never);
    expect(message.embeds[0]!.description).toBe("**lee** asked for someone to read the guide **Set up OBS**.");
    expect(message.components![0]!.components[0]).toMatchObject({
      label: "Open the post",
      url: `https://admin.example/content/${POST}`,
    });
    const byAgent = await sent("content.review_changed", { ...review, agent_name: "Claude" } as never);
    expect(byAgent.embeds[0]!.description).toBe(
      "**lee**'s AI agent **Claude** asked for someone to read the guide **Set up OBS**.",
    );
    const changes = await sent("content.review_changed", { ...review, state: "changes" } as never);
    expect(changes.embeds[0]!.description).toBe("**lee** asked for changes to the guide **Set up OBS**.");
  });
});

describe("a reader's comment", () => {
  // What the database sends. The extra fields stand for anything it might ever add.
  const post = { ...comment, actor_twitch_username: null, body: "secret words", name: "some_reader" };

  test("says which post it is on and links the page to approve it", async () => {
    const message = await sent("content.reader_comment_waiting", post as never);
    expect(message.embeds[0]!.description).toBe(
      "A reader commented on the guide **Set up OBS**. It isn't on the site until an admin approves it.",
    );
    expect(message.components![0]!.components).toMatchObject([
      { label: "Open waiting comments", url: "https://admin.example/content/reader-comments" },
    ]);
  });

  test("a reported one links the reports", async () => {
    const message = await sent("content.reader_comment_reported", post as never);
    expect(message.embeds[0]!.description).toBe(
      "A reader reported a comment on the guide **Set up OBS**. It stays up until an admin looks at it.",
    );
    expect(message.components![0]!.components[0]).toMatchObject({
      url: "https://admin.example/content/reader-comments?view=reported",
    });
  });

  test("never says who wrote it or what", async () => {
    for (const type of ["content.reader_comment_waiting", "content.reader_comment_reported"]) {
      expect(JSON.stringify(await sent(type, post as never))).not.toMatch(/secret words|some_reader|Is this still true/);
    }
  });
});

test("no other event notifies anyone", async () => {
  for (const type of ["content.review_changed", "content.reader_comment_waiting", "content.published", "message.deleted", "some.new_event"]) {
    const message = await sent(type, { ...comment, mention_discord_ids: [LEE] } as never);
    expect(message.content).toBeUndefined();
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
  }
});
