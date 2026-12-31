import { beforeEach, describe, expect, test } from "bun:test";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import { buttonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";
import { buttons, deletePosts, design, designOfTwo, embed, fault, linkButton, messageAnswers, posted, postsIn, refusal, resetMessages, serverForMessages, takeFromBot, textsIn } from "@/test/fake-messages";

const client = await bot.startBot();
const { publishMessage, deleteMessage, takeDownMessage } = await import("./publish-message");

const GUILD = "90000000000000002";
const OTHER_GUILD = "90000000000000003";
const ID = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000aa";
const { general, ticket: second, lobby } = bot.idsIn(GUILD);

const guild = () => client.guilds.cache.get(GUILD)!;
const row = () => rowsOf("discord_built_messages").find(({ id }) => id === ID);
const publish = (channelId = general) => publishMessage({ guild: guild(), id: ID, channelId, userId: USER });
const remove = () => deleteMessage({ guild: guild(), id: ID });
const takeDown = () => takeDownMessage({ guild: guild(), id: ID });

function save(draft: unknown, patch: Record<string, unknown> = {}): void {
  const current = row();
  if (current) Object.assign(current, { draft }, patch);
  else rowsOf("discord_built_messages").push({ id: ID, guild_id: GUILD, name: "Rules", draft, published: null, channel_id: null, message_ids: [], ...patch });
}

beforeEach(() => {
  bot.resetBot();
  resetMessages();
  serverForMessages(GUILD);
  rowsOf("users").push({ id: USER, name: "Someone", email: null, avatar_url: null });
  rowsOf("integrations_twitch").push({ user_id: USER, twitch_user_id: "1", twitch_username: "Some_Streamer", profile_image_url: null, broadcaster_type: "" });
});

describe("publishing", () => {
  test("posts the design, filled in, and remembers where it is", async () => {
    const saved = design(embed("e", "Follow [streamer.url]"));
    save(saved);
    const result = await publish();

    expect(textsIn(general)).toEqual(["Follow https://twitch.tv/some_streamer"]);
    const ids = postsIn(general).map((post) => post.id);
    expect(result).toEqual({ ok: true, channelId: general, messageIds: ids });
    expect(row()).toMatchObject({ published: saved, channel_id: general, message_ids: ids });
  });

  test("says what is wrong when a placeholder can't be filled in", async () => {
    rowsOf("integrations_twitch").length = 0;
    save(design(embed("e", "Follow [streamer.url]")));
    const result = await publish();
    expect(result).toMatchObject({ ok: false, code: "design" });
    expect(result.ok ? "" : result.error).toContain("[streamer.url]");
    expect(postsIn(general)).toEqual([]);
  });

  test("pings nobody", async () => {
    save(design(embed("e", "<@1> @everyone")));
    await publish();
    expect(postsIn(general)[0]?.body.allowed_mentions).toEqual({ parse: [] });
  });

  test("a second time posts a new one and takes the old one away, so that nothing says edited", async () => {
    save(design(embed("e", "Old")));
    await publish();
    const [before] = postsIn(general);
    save(design(embed("e", "New")));
    await publish();
    expect(textsIn(general)).toEqual(["New"]);
    expect(postsIn(general)[0]?.id).not.toBe(before!.id);
    expect(bot.sent.filter(({ method }) => method === "PATCH")).toEqual([]);
    expect(row()).toMatchObject({ message_ids: postsIn(general).map(({ id }) => id) });
  });

  test("remembers an old one in the same channel that can't be deleted, and the next try deletes it", async () => {
    save(design(embed("e", "Old")));
    await publish();
    save(design(embed("e", "New")));
    messageAnswers.with = (method) => (method === "DELETE" ? fault() : null);
    const result = await publish();
    expect(result).toMatchObject({ ok: false, code: "partly_sent" });
    expect(result.ok ? "" : result.error).toContain("Try again");
    expect(textsIn(general)).toEqual(["Old", "New"]);

    messageAnswers.with = null;
    expect(await publish()).toMatchObject({ ok: true });
    expect(textsIn(general)).toEqual(["New"]);
  });

  describe("to the servers that follow the channel", () => {
    const published = () => bot.sent.filter(({ path }) => path.endsWith("/crosspost")).map(({ path }) => path);

    const asked = (method: string) => bot.sent.filter((request) => request.method === method);
    const idsNow = () => postsIn(general).map(({ id }) => id);

    /** An announcement channel, with a message in it that went to followers. */
    async function postForFollowers(draft = design(embed("e", "Old"))): Promise<string[]> {
      bot.gateway("CHANNEL_UPDATE", { id: general, guild_id: GUILD, type: ChannelType.GuildAnnouncement, name: "news", position: 0, permission_overwrites: [], parent_id: null });
      save(draft, { send_to_followers: true });
      expect(await publish()).toMatchObject({ ok: true });
      return idsNow();
    }

    test("goes with every message of the design", async () => {
      const ids = await postForFollowers(designOfTwo("First", "Second"));
      expect(ids).toHaveLength(2);
      expect(published()).toEqual(ids.map((id) => `/channels/${general}/messages/${id}/crosspost`));
    });

    test("is edited where it stands, because they lose their copy with a deleted one", async () => {
      const ids = await postForFollowers();
      const saved = design(embed("e", "New"));
      save(saved);
      expect(await publish()).toEqual({ ok: true, channelId: general, messageIds: ids });
      expect(textsIn(general)).toEqual(["New"]);
      expect(asked("DELETE")).toEqual([]);
      expect(published()).toHaveLength(1);
      expect(row()).toMatchObject({ published: saved, channel_id: general, message_ids: ids });
    });

    test("is edited too when a person published it, or the switch is off by now", async () => {
      const ids = await postForFollowers();
      save(design(embed("e", "New")), { send_to_followers: false });
      await publish();
      expect(idsNow()).toEqual(ids);
      expect(textsIn(general)).toEqual(["New"]);
    });

    test("is edited when Discord doesn't say whether they have it", async () => {
      const ids = await postForFollowers();
      bot.discordAnswers.with = ((usual) => (method, path) => (method === "GET" && path.includes("/messages/") ? refusal(403, 50001) : usual?.(method, path) ?? null))(bot.discordAnswers.with);
      save(designOfTwo("New", "More"));
      await publish();
      expect(idsNow()[0]).toBe(ids[0]!);
      expect(published()).toContain(`/channels/${general}/messages/${idsNow()[1]}/crosspost`);
    });

    test("gets only the part that is new, and loses the part that went", async () => {
      const [first] = await postForFollowers();
      save(designOfTwo("First", "Second"));
      await publish();
      expect(textsIn(general)).toEqual(["First", "Second"]);
      const [same, added] = idsNow();
      expect(same).toBe(first!);
      expect(published()).toEqual([first, added].map((id) => `/channels/${general}/messages/${id}/crosspost`));

      save(design(embed("e", "One")));
      await publish();
      expect(idsNow()).toEqual([first!]);
      expect(textsIn(general)).toEqual(["One"]);
    });

    test("goes again when somebody deleted a part of it", async () => {
      const before = await postForFollowers(designOfTwo("First", "Second"));
      deletePosts(general, 1);
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["First", "Second"]);
      expect(published()).toEqual([...before, ...idsNow()].map((id) => `/channels/${general}/messages/${id}/crosspost`));
    });

    test("goes when the switch comes on after the first post", async () => {
      await postForFollowers();
      deletePosts(general);
      save(design(embed("e", "Hi")), { published: null, channel_id: null, message_ids: [], send_to_followers: false });
      await publish();
      expect(published()).toHaveLength(1);
      save(design(embed("e", "Hi")), { send_to_followers: true });
      await publish();
      expect(published()).toHaveLength(2);
      expect(published()[1]).toContain(idsNow()[0]!);
    });

    const foldout = design({ id: "f", type: "foldout", items: [{ id: "i", label: "Rules", description: "", text: "Be kind", expanded: false }] });

    test("keeps the old one when it can't be edited and the new one doesn't get through", async () => {
      const ids = await postForFollowers();
      const old = row()!.published;
      save(foldout);
      messageAnswers.with = (method, path) => (method === "POST" && path.endsWith("/messages") ? refusal(400, 50035) : null);
      expect(await publish()).toMatchObject({ ok: false, code: "design" });
      expect(textsIn(general)).toEqual(["Old"]);
      expect(row()).toMatchObject({ published: old, message_ids: ids });
    });

    test("remembers a part that can't be deleted, and the next try deletes it", async () => {
      const [first] = await postForFollowers(designOfTwo("First", "Second"));
      save(design(embed("e", "One")));
      messageAnswers.with = (method) => (method === "DELETE" ? fault() : null);
      expect(await publish()).toMatchObject({ ok: false, code: "partly_sent" });
      expect(textsIn(general)).toEqual(["One", "Second"]);
      expect(row()!.message_ids).toHaveLength(2);

      messageAnswers.with = null;
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["One"]);
      expect(published()).toHaveLength(2);
      expect(first).toBeDefined();
    });

    test("keeps its order when a part that couldn't be deleted is still there", async () => {
      await postForFollowers(design(embed("e1", "1"), buttons(linkButton), embed("e2", "2"), { ...buttons(linkButton), id: "row2" }, embed("e3", "3")));
      save(designOfTwo("One", "Two"));
      messageAnswers.with = (method) => (method === "DELETE" ? fault() : null);
      await publish();
      messageAnswers.with = null;
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["One", "Two"]);
    });

    test("goes to the ones of a new channel, also when the old one can't be deleted", async () => {
      await postForFollowers();
      messageAnswers.with = (method) => (method === "DELETE" ? refusal(403, 50001) : null);
      expect(await publish(second)).toMatchObject({ ok: false, code: "partly_sent" });
      expect(published().at(-1)).toBe(`/channels/${second}/messages/${postsIn(second)[0]!.id}/crosspost`);
    });

    test("gets the parts that are still missing after an update that failed halfway", async () => {
      const [first] = await postForFollowers();
      save(design(embed("e1", "1"), buttons(linkButton), embed("e2", "2"), { ...buttons(linkButton), id: "row2" }, embed("e3", "3")));
      let sends = 0;
      messageAnswers.with = (method, path) => (method === "POST" && path.endsWith("/messages") && ++sends > 1 ? fault() : null);
      expect(await publish()).toMatchObject({ ok: false, code: "partly_sent" });
      expect(published()).toHaveLength(1);

      messageAnswers.with = null;
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["1", "2", "3"]);
      expect(idsNow()[0]).toBe(first!);
      expect(published()).toEqual(idsNow().map((id) => `/channels/${general}/messages/${id}/crosspost`));
    });

    test("doesn't ask to delete it when only saving an edit fails", async () => {
      const ids = await postForFollowers();
      save(design(embed("e", "New")));
      outage.of = (name) => name === "discord_built_messages" && textsIn(general).includes("New");
      const result = await publish();
      expect(result).toMatchObject({ ok: false, code: "other" });
      expect(result.ok ? "" : result.error).not.toContain("Delete");
      expect(idsNow()).toEqual(ids);
    });

    test("goes again when somebody deleted it", async () => {
      const [before] = await postForFollowers();
      deletePosts(general);
      save(design(embed("e", "New")));
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["New"]);
      expect(published()).toEqual([before, ...idsNow()].map((id) => `/channels/${general}/messages/${id}/crosspost`));
    });

    test("goes again when Discord can't edit it, because it is in another style now", async () => {
      const [before] = await postForFollowers();
      save(foldout);
      expect(await publish()).toMatchObject({ ok: true });
      const [after, ...others] = idsNow();
      expect(others).toEqual([]);
      expect(after).not.toBe(before!);
      expect(published()).toEqual([before, after].map((id) => `/channels/${general}/messages/${id}/crosspost`));
    });

    test("stays as it was when the edit fails, and the next try does it", async () => {
      const ids = await postForFollowers();
      const old = row()!.published;
      save(design(embed("e", "New")));
      messageAnswers.with = (method) => (method === "PATCH" ? fault() : null);
      expect(await publish()).toMatchObject({ ok: false });
      expect(textsIn(general)).toEqual(["Old"]);
      expect(row()).toMatchObject({ published: old, message_ids: ids });

      messageAnswers.with = null;
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["New"]);
      expect(idsNow()).toEqual(ids);
    });

    test("is posted again in another channel, and goes from there", async () => {
      await postForFollowers();
      expect(await publish(second)).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual([]);
      expect(textsIn(second)).toEqual(["Old"]);
      expect(published().at(-1)).toBe(`/channels/${second}/messages/${postsIn(second)[0]!.id}/crosspost`);
    });

    test("doesn't go when it is off", async () => {
      save(design(embed("e", "Hi")), { send_to_followers: false });
      await publish();
      expect(published()).toEqual([]);
    });

    test("is no error when Discord doesn't do it", async () => {
      messageAnswers.with = (_, path) => (path.endsWith("/crosspost") ? Response.json({ retry_after: 1800, message: "slow down" }, { status: 429 }) : null);
      save(design(embed("e", "Hi")), { send_to_followers: true });
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["Hi"]);
      expect(bot.reported).toEqual([]);
    });
  });

  test("in another channel takes the old one away", async () => {
    save(design(embed("e", "Hi")));
    await publish();
    await publish(second);
    expect(textsIn(general)).toEqual([]);
    expect(textsIn(second)).toEqual(["Hi"]);
    expect(row()).toMatchObject({ channel_id: second, message_ids: postsIn(second).map(({ id }) => id) });
  });

  test("goes on when the old channel is gone", async () => {
    save(design(embed("e", "Hi")), { channel_id: `${GUILD}77`, message_ids: ["1"] });
    bot.discordAnswers.with = ((usual) => (method, path) => (path === `/channels/${GUILD}77` ? refusal(404, 10003) : usual?.(method, path) ?? null))(bot.discordAnswers.with);
    expect(await publish()).toMatchObject({ ok: true });
  });

  test("says so when the old one can't be deleted, and counts as published", async () => {
    const saved = design(embed("e", "Hi"));
    save(saved);
    await publish();
    messageAnswers.with = (method, path) => (method === "DELETE" && path.startsWith(`/channels/${general}/`) ? refusal(403, 50001) : null);
    const name = (id: string) => guild().channels.cache.get(id)!.name;
    expect(await publish(second)).toEqual({
      ok: false,
      code: "partly_sent",
      error: `The message is in #${name(second)} now, but the bot couldn't delete the old one in #${name(general)}. Delete that one yourself in Discord.`,
    });
    expect(textsIn(second)).toEqual(["Hi"]);
    expect(row()).toMatchObject({ published: saved, channel_id: second, message_ids: postsIn(second).map(({ id }) => id) });
    expect(await publish(second)).toMatchObject({ ok: true });
  });

  test("twice at once posts it once", async () => {
    save(design(embed("e", "Hi")));
    const results = await Promise.all([publish(), publish()]);
    expect(results.map((result) => (result.ok ? "ok" : result.code)).sort()).toEqual(["busy", "ok"]);
    expect(textsIn(general)).toEqual(["Hi"]);
  });

  test("is posted once when the answer of Discord got lost", async () => {
    save(design(embed("e", "Hi")));
    let lost = false;
    messageAnswers.with = (method, _path, body) => {
      if (method !== "POST" || lost) return null;
      lost = true;
      posted.push({ id: "65000000000000999", channelId: general, body });
      return fault();
    };
    expect(await publish()).toMatchObject({ ok: true, messageIds: ["65000000000000999"] });
    expect(textsIn(general)).toEqual(["Hi"]);
  });
});

describe("publishing is refused", () => {
  const refused = async (code: string, channelId?: string) => {
    const result = await publish(channelId);
    expect(result).toMatchObject({ ok: false, code });
    expect(bot.sent.filter(({ method }) => method === "POST")).toEqual([]);
    return result.ok ? "" : result.error;
  };

  test("for a message of another server", async () => {
    save(design(embed("e", "Hi")), { guild_id: OTHER_GUILD });
    await refused("not_found");
  });

  test("for a design we can't read, that is empty, or that is too long once it is filled in", async () => {
    save({ version: 99 });
    await refused("design");
    save(design());
    await refused("design");
    rowsOf("integrations_twitch")[0]!.twitch_username = "x".repeat(25);
    save(design(embed("e", `${"a".repeat(4080)}[streamer.name]`)));
    expect(await refused("design")).toContain("Discord allows");
  });

  test("for a voice channel and a channel of another server", async () => {
    serverForMessages(OTHER_GUILD);
    save(design(embed("e", "Hi")));
    await refused("channel", lobby);
    await refused("channel", bot.idsIn(OTHER_GUILD).general);
  });

  test("with the permission that is missing by name, and only the ones this message needs", async () => {
    takeFromBot(GUILD, PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles);
    save(design(embed("e", "Hi")));
    const text = await refused("channel");
    expect(text).toContain("Embed Links");
    expect(text).not.toContain("Attach Files");
    save(design({ id: "x", type: "banner", text: "", image: null }));
    expect(await refused("channel")).toContain("Attach Files");
  });

  test("without the name of a channel the bot can't see", async () => {
    takeFromBot(GUILD, PermissionFlagsBits.ViewChannel);
    save(design(embed("e", "Hi")));
    const text = await refused("channel");
    expect(text).toContain("can't see that channel");
    expect(text).not.toContain("#");
  });

  test("as a try for later when Discord doesn't say whether the channel exists", async () => {
    save(design(embed("e", "Hi")));
    bot.discordAnswers.with = () => fault();
    expect(await refused("other", `${GUILD}77`)).toContain("Try again");
  });

  test("when it can't tell whether the old message is still there", async () => {
    save(design(embed("e", "Hi")), { channel_id: `${GUILD}77`, message_ids: ["1"] });
    bot.discordAnswers.with = () => fault();
    await refused("other");
    expect(row()).toMatchObject({ message_ids: ["1"] });
  });
});

describe("Discord stops halfway", () => {
  const failSecond = (answer: () => Response) => {
    messageAnswers.with = (method, _path, body) => (method === "POST" && body.embeds?.[0]?.description === "Two" ? answer() : null);
  };

  test("the next publish finishes it", async () => {
    const saved = designOfTwo("One", "Two");
    save(saved);
    failSecond(fault);
    expect(await publish()).toMatchObject({ ok: false, code: "partly_sent" });
    expect(row()).toMatchObject({ published: null, channel_id: general, message_ids: postsIn(general).map(({ id }) => id) });
    expect(bot.reported).toHaveLength(1);

    messageAnswers.with = null;
    expect(await publish()).toMatchObject({ ok: true });
    expect(textsIn(general)).toEqual(["One", "Two"]);
    expect(row()).toMatchObject({ published: saved });
  });

  test("the reason decides what the streamer is told", async () => {
    save(designOfTwo("One", "Two"));
    failSecond(() => refusal(400, 50035));
    expect(await publish()).toMatchObject({ code: "design" });
    failSecond(() => refusal(403, 50013));
    expect(await publish()).toMatchObject({ code: "channel" });
  });

  test("nothing posted at all isn't called a part", async () => {
    save(design(embed("e", "Hi")));
    messageAnswers.with = () => fault();
    expect(await publish()).toMatchObject({ code: "other" });
  });

  describe("while the old one still has to go", () => {
    const idsOf = (channelId: string) => postsIn(channelId).map(({ id }) => id);
    const nameOf = (channelId: string) => guild().channels.cache.get(channelId)!.name;

    beforeEach(async () => {
      save(designOfTwo("One", "Two"));
      await publish();
    });

    test.each([
      ["Discord doesn't answer", () => fault(), "other"],
      ["Discord doesn't take the new one", () => refusal(400, 50035), "design"],
    ])("one that can't move because %s stays where it is, and the next try moves it", async (_why, answer, code) => {
      const before = idsOf(general);
      messageAnswers.with = (method) => (method === "POST" ? answer() : null);
      const result = await publish(second);
      expect(result).toMatchObject({ ok: false, code });
      expect(result.ok ? "" : result.error).toEndWith(`Nothing changed in #${nameOf(general)}.`);
      expect(idsOf(general)).toEqual(before);
      expect(row()).toMatchObject({ channel_id: general, message_ids: before });

      messageAnswers.with = null;
      expect(await publish(second)).toMatchObject({ ok: true });
      expect([textsIn(general), textsIn(second)]).toEqual([[], ["One", "Two"]]);
    });

    test("one that can't be replaced in the same channel stays as it is, and isn't there twice after the next try", async () => {
      const before = idsOf(general);
      const saved = { ...row() };
      messageAnswers.with = (method, _path, body) => (method === "POST" && body.embeds?.[0]?.description === "Two" ? fault() : null);
      expect(await publish()).toMatchObject({ ok: false });
      expect(idsOf(general)).toEqual(before);
      expect(row()).toEqual(saved);

      // Now a part of the new one can't be deleted either.
      messageAnswers.with = (method, _path, body) => (method === "DELETE" || body?.embeds?.[0]?.description === "Two" ? fault() : null);
      expect(await publish()).toMatchObject({ ok: false });
      expect(textsIn(general)).toEqual(["One", "Two", "One"]);

      messageAnswers.with = null;
      expect(await publish()).toMatchObject({ ok: true });
      expect(textsIn(general)).toEqual(["One", "Two"]);
      expect(await takeDown()).toEqual({ ok: true });
      expect(textsIn(general)).toEqual([]);
    });

    test("a part that got to the new channel goes again, or it says where that is", async () => {
      const failsOnTwo = (body: { embeds?: { description?: string }[] }) => (body.embeds?.[0]?.description === "Two" ? fault() : null);
      messageAnswers.with = (_method, _path, body) => failsOnTwo(body);
      expect(await publish(second)).toMatchObject({ ok: false, code: "other" });
      expect([textsIn(general), textsIn(second)]).toEqual([["One", "Two"], []]);

      messageAnswers.with = (method, _path, body) => (method === "DELETE" ? refusal(403, 50001) : failsOnTwo(body));
      const result = await publish(second);
      expect(result.ok ? "" : result.error).toEndWith(`A part of the new one is in #${nameOf(second)}. Delete that part yourself in Discord.`);
      expect(textsIn(second)).toEqual(["One"]);
      expect(row()).toMatchObject({ channel_id: general, message_ids: idsOf(general) });
    });
  });
});

test("a post that couldn't be saved says that it is there", async () => {
  save(design(embed("e", "Hi")));
  // The saves are the only changes to this table.
  outage.of = (name) => name === "discord_built_messages" && postsIn(general).length > 0;
  const result = await publish();
  expect(result).toMatchObject({ ok: false, code: "other" });
  expect(result.ok ? "" : result.error).toContain("saving that here failed");
}, 10_000);

describe("taking it out of Discord", () => {
  const DRAFT = { published: null, channel_id: null, message_ids: [], published_at: null };
  const saved = designOfTwo("One", "Two");

  beforeEach(async () => {
    save(saved);
    await publish();
  });

  test("leaves a draft with the same design, which can be posted again", async () => {
    expect(await takeDown()).toEqual({ ok: true });
    expect(postsIn(general)).toEqual([]);
    expect(row()).toMatchObject({ ...DRAFT, draft: saved, name: "Rules" });

    expect(await publish()).toMatchObject({ ok: true });
    expect(textsIn(general)).toEqual(["One", "Two"]);
  });

  test("is done when somebody already deleted the message, its channel or the row", async () => {
    deletePosts(general);
    expect(await takeDown()).toEqual({ ok: true });
    expect(row()).toMatchObject(DRAFT);

    save(saved, { channel_id: `${GUILD}77`, message_ids: ["1"] });
    bot.discordAnswers.with = () => refusal(404, 10003);
    expect(await takeDown()).toEqual({ ok: true });
    expect(row()).toMatchObject(DRAFT);

    rowsOf("discord_built_messages").length = 0;
    expect(await takeDown()).toEqual({ ok: true });
  });

  test("isn't done when Discord doesn't answer or the bot can't get in: it stays posted", async () => {
    const before = { ...row() };
    messageAnswers.with = () => fault();
    expect(await takeDown()).toMatchObject({ ok: false, code: "other", error: "Discord didn't answer. Try again in a minute." });
    messageAnswers.with = () => refusal(403, 50001);
    expect(await takeDown()).toMatchObject({ ok: false, code: "channel" });
    expect(row()).toEqual(before);
  });

  test("isn't done either when its channel exists, but the bot may not know it", async () => {
    const hidden = `${GUILD}77`;
    save(saved, { channel_id: hidden, message_ids: ["1"] });
    bot.discordAnswers.with = () => refusal(403, 50001);
    expect(await takeDown()).toMatchObject({ ok: false, code: "channel" });
    expect(await publish()).toMatchObject({ ok: false, code: "channel" });
    expect(row()).toMatchObject({ channel_id: hidden, message_ids: ["1"] });
  });

  test("waits for nothing that is being posted: one of the two is told to try again", async () => {
    const results = await Promise.all([publish(), takeDown()]);
    expect(results.map((result) => (result.ok ? "ok" : result.code))).toEqual(["ok", "busy"]);
    expect(textsIn(general)).toEqual(["One", "Two"]);
  });

  test("a save that fails says so, and a second try finishes it", async () => {
    outage.of = (name) => name === "discord_built_messages" && postsIn(general).length === 0;
    expect(await takeDown()).toMatchObject({ ok: false, code: "other", error: expect.stringContaining("Take it out once more") });
    outage.of = null;
    expect(await takeDown()).toEqual({ ok: true });
    expect(row()).toMatchObject(DRAFT);
  }, 10_000);
});

describe("deleting", () => {
  beforeEach(async () => {
    save(designOfTwo("One", "Two"));
    await publish();
  });

  test("takes every part out of Discord, and the row with it", async () => {
    expect(await remove()).toEqual({ ok: true });
    expect(postsIn(general)).toEqual([]);
    expect(row()).toBeUndefined();
    expect(await remove()).toEqual({ ok: true });
  });

  test("goes on past one that a moderator already deleted", async () => {
    deletePosts(general, 1);
    expect(await remove()).toEqual({ ok: true });
    expect(postsIn(general)).toEqual([]);
  });

  test("keeps the row when Discord didn't delete it", async () => {
    messageAnswers.with = () => fault();
    expect(await remove()).toMatchObject({ ok: false, code: "other" });
    expect(row()).toBeDefined();
    messageAnswers.with = () => refusal(403, 50001);
    expect(await remove()).toMatchObject({ ok: false, code: "channel" });
    expect(row()).toBeDefined();
  });

  test("forgets what was wrong with its timed messages, and only with those", async () => {
    const problem = { guild_id: GUILD, feature: "messages", code: "channel_gone" };
    rowsOf("discord_message_schedules").push({ id: "s1", guild_id: GUILD, message_id: ID }, { id: "s2", guild_id: GUILD, message_id: "another" });
    rowsOf("discord_server_problems").push({ ...problem, subject_id: "s1" }, { ...problem, subject_id: "s2" });
    await remove();
    expect(rowsOf("discord_server_problems").map((each) => each.subject_id)).toEqual(["s2"]);
  });

  test("of a message of another server does nothing", async () => {
    Object.assign(row()!, { guild_id: OTHER_GUILD });
    expect(await remove()).toEqual({ ok: true });
    expect(textsIn(general)).toEqual(["One", "Two"]);
    expect(row()).toBeDefined();
  });
});

test("a button of StreamWizard's own server does nothing in a streamer's, and says so", async () => {
  bot.pressButton(GUILD, buttonCustomId("link_account", "b1"));
  await bot.settle();
  expect(bot.answers()).toEqual(["This doesn't work in this server."]);
});
