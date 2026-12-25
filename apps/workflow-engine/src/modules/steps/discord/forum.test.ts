import { describe, expect, test } from "bun:test";
import { discordCreateForumPost, discordCreateThread, discordDeleteMessage, discordEditMessage, discordSendMessage } from "@repo/workflows/catalog/discord-messages";
import { ctx } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { createForumPostHandler } from "./forum";
import { deleteDiscordMessageHandler, editMessageHandler, sendMessageHandler } from "./messages";
import { CHAT, discordServices, fakeDiscord, FORUM, HIDDEN, MEDIA, MINE, TAG_LIVE, TAG_NEWS, THEIR_FORUM, VIP } from "./test-kit";
import { createThreadHandler } from "./threads";

const discord = fakeDiscord();
const POST = "900000000000000001";
const LINK = `https://discord.com/channels/${MINE}/${POST}`;
const scope = { event: { said: "@everyone hi", nothing: "" }, steps: { post: { messageId: POST, threadId: POST } } };
const REQUIRE_TAG = 1 << 4;
const MAYBE = { skip: expect.stringContaining("may not have happened") };

const post = (services: StepServices, config: object = {}, over: Partial<StepContext> = {}) =>
  createForumPostHandler.run({
    config: discordCreateForumPost.config.parse({ channelId: FORUM, title: "Live now", text: "Come and watch", ...config }),
    scope,
    ctx: { ...ctx, ...over },
    services,
  });

describe("Make a Discord forum post", () => {
  test("posts the title, message and tags, and remembers the post as this workflow's", async () => {
    const { services, rows } = discordServices();
    expect(await post(services, { title: "{{ event.said }}", text: "{{ event.said }}", tagIds: [TAG_NEWS] })).toEqual({
      ok: true,
      message: "Posted in the forum channel-03",
      outputs: { messageId: POST, threadId: POST, url: LINK },
    });
    expect(discord.changes).toEqual([
      {
        method: "POST",
        path: `/channels/${FORUM}/threads`,
        body: { name: "@\u200beveryone hi", applied_tags: [TAG_NEWS], message: { content: "@\u200beveryone hi", embeds: [], components: [], allowed_mentions: { parse: [] } } },
        reason: expect.any(String),
      },
    ]);
    expect(rows.messages).toEqual([{ guildId: MINE, channelId: POST, messageId: POST, workflowId: ctx.workflowId, userId: ctx.userId }]);
  });

  test("a test says so in the title and the message, keeps the tag and pings nobody", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    const { services } = discordServices();
    await post(services, { ping: VIP, tagIds: [TAG_LIVE] }, { test: true });
    expect(discord.changes[0]?.body).toMatchObject({ name: "[test] Live now", applied_tags: [TAG_LIVE], message: { content: "[test] Come and watch", allowed_mentions: { parse: [] } } });
    await post(services, { ping: VIP }, { idempotencyKey: "live" });
    expect(discord.changes[1]?.body).toMatchObject({ message: { content: `<@&${VIP}>\nCome and watch`, allowed_mentions: { roles: [VIP] } } });
  });

  test("without a title or a message nothing is posted", async () => {
    const { services } = discordServices();
    expect(await post(services, { title: "{{ event.nothing }}" })).toEqual({ skip: "The post's title was empty." });
    expect(await post(services, { title: "{{ event.nothing }}" }, { test: true })).toEqual({ skip: "The post's title was empty." });
    expect(await post(services, { text: "{{ event.nothing }}" })).toEqual({ skip: "There was nothing to post." });
    expect(discord.changes).toEqual([]);
  });

  test.each([
    ["another streamer's forum", THEIR_FORUM, "isn't in one of your Discord servers"],
    ["a forum the bot can't see", HIDDEN, "Give it View Channel"],
    ["a deleted forum", "300000000000000099", "doesn't exist any more"],
    ["a media channel", MEDIA, "media channel"],
    ["a text channel", CHAT, "Send a Discord message"],
  ])("not in %s", async (_what, channelId, words) => {
    const { services, rows } = discordServices();
    await expect(post(services, { channelId })).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining(words) });
    expect(discord.changes).toEqual([]);
    expect(rows.messages).toEqual([]);
  });

  test("a tag that was deleted is left out and said, unless the forum asks for one", async () => {
    const { services } = discordServices();
    const forum = discord.state.channels[FORUM]!;
    forum.available_tags = [{ id: TAG_LIVE, name: "Live", moderated: false }];
    expect(await post(services, { tagIds: [TAG_LIVE, TAG_NEWS] })).toMatchObject({ message: "Posted in the forum channel-03, without a tag that was deleted" });
    expect(discord.changes[0]?.body.applied_tags).toEqual([TAG_LIVE]);

    forum.flags = REQUIRE_TAG;
    const again = { idempotencyKey: "again" };
    await expect(post(services, { tagIds: [TAG_NEWS] }, again)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("was deleted") });
    await expect(post(services, {}, again)).rejects.toMatchObject({ retryable: false, userMessage: "Every post in that forum needs a tag. Pick one in this step." });
    expect(discord.changes).toHaveLength(1);
    expect(await post(services, { tagIds: [TAG_LIVE] }, again)).toMatchObject({ ok: true });
  });

  test("what Discord refuses says what to do, and the next try does post", async () => {
    const { services } = discordServices();
    discord.refuseNext(403, 50013);
    await expect(post(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("Send Messages (Create Posts)") });
    discord.refuseNext(400, 40067);
    await expect(post(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("needs a tag") });
    discord.slowDownNext(2);
    expect(await post(services)).toMatchObject({ retryAt: expect.any(Date) });
    expect(await post(services)).toMatchObject({ ok: true });
    expect(discord.state.threads).toHaveLength(1);
  });

  test("never a second post after a lost answer or an engine that stopped halfway", async () => {
    const lost = discordServices().services;
    discord.loseNextAnswer();
    expect(await post(lost)).toEqual(MAYBE);
    expect(await post(lost)).toEqual(MAYBE);
    expect(discord.state.threads).toHaveLength(1);

    const stopped = discordServices().services;
    expect(await post(stopped)).toMatchObject({ ok: true });
    expect(await post(stopped)).toEqual(MAYBE);
    expect(discord.state.threads).toHaveLength(2);
  });

  test("a post we couldn't save still counts as made, and the history says what that means", async () => {
    const { services } = discordServices();
    const down = { ...services, discord: { ...services.discord!, recordMessage: () => Promise.reject(new Error("database down")) } };
    expect(await post(down)).toMatchObject({ ok: true, message: expect.stringContaining("can't edit or delete it later"), outputs: { threadId: POST } });
  });
});

describe("the steps after it", () => {
  const messageId = "{{ steps.post.messageId }}";
  const edit = (services: StepServices) => editMessageHandler.run({ config: discordEditMessage.config.parse({ messageId, text: "Offline" }), scope, ctx, services });
  const remove = (services: StepServices) => deleteDiscordMessageHandler.run({ config: discordDeleteMessage.config.parse({ messageId }), scope, ctx, services });

  test("edit the post's message and post in its thread", async () => {
    const { services } = discordServices();
    await post(services);
    expect(await edit(services)).toMatchObject({ ok: true });
    expect(discord.changes[1]).toMatchObject({ method: "PATCH", path: `/channels/${POST}/messages/${POST}`, body: { content: "Offline" } });
    const config = discordSendMessage.config.parse({ channelId: "{{ steps.post.threadId }}", text: "First!" });
    expect(await sendMessageHandler.run({ config, scope, ctx: { ...ctx, idempotencyKey: "reply" }, services })).toMatchObject({ ok: true });
    expect(discord.changes[2]?.path).toBe(`/channels/${POST}/messages`);
  });

  test("a post that Discord closed says how to open it", async () => {
    const { services } = discordServices();
    await post(services);
    discord.refuseNext(400, 50083);
    await expect(edit(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("opens again") });
  });

  test("delete the whole post, or say what the bot misses", async () => {
    const { services, rows } = discordServices();
    await post(services);
    discord.refuseNext(403, 50013);
    await expect(remove(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("Manage Threads") });
    expect(rows.messages).toHaveLength(1);
    expect(await remove(services)).toEqual({ ok: true, message: "Deleted the forum post" });
    expect(discord.changes.at(-1)).toMatchObject({ method: "DELETE", path: `/channels/${POST}` });
    expect(discord.state.threads).toEqual([]);
    expect(rows.messages).toEqual([]);
    expect(await remove(services)).toEqual({ skip: expect.stringContaining("no message of this workflow") });
  });

  test("a post somebody deleted is just gone", async () => {
    const { services, rows } = discordServices();
    await post(services);
    discord.state.threads = [];
    expect(await remove(services)).toEqual({ ok: true, message: "Deleted the forum post" });
    expect(rows.messages).toEqual([]);
  });

  test("a thread under the post's message is the post itself", async () => {
    const { services } = discordServices();
    await post(services);
    const config = discordCreateThread.config.parse({ under: "message", messageId, name: "Votes" });
    expect(await createThreadHandler.run({ config, scope, ctx: { ...ctx, idempotencyKey: "thread" }, services })).toMatchObject({ ok: true, outputs: { threadId: POST, url: LINK } });
    expect(discord.changes).toHaveLength(1);
  });

  test("a message or a thread in a forum says which step to use", async () => {
    const { services } = discordServices();
    const message = discordSendMessage.config.parse({ channelId: FORUM, text: "Hi" });
    const thread = discordCreateThread.config.parse({ channelId: FORUM, name: "Hi" });
    const words = { retryable: false, userMessage: expect.stringContaining("Make a Discord forum post") };
    await expect(sendMessageHandler.run({ config: message, scope, ctx, services })).rejects.toMatchObject(words);
    await expect(createThreadHandler.run({ config: thread, scope, ctx, services })).rejects.toMatchObject(words);
    expect(discord.changes).toEqual([]);
  });
});
