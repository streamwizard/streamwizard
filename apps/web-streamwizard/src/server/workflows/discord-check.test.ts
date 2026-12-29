import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../test/fake-discord";
import type { ServerLook } from "./discord-lists";

// What a save finds out about the Discord channels, forums, roles, pings and
// servers in a workflow. The builder only offers the streamer's own, so this is about what
// else a request can hold, and about what changed in Discord since.

const HOME = "100000000000009001";
const SECOND = "100000000000009002";
const CHANNEL = "100000000000000101";
const VOICE = "100000000000000102";
const ROLE = "100000000000000201";
const STAFF = "100000000000000202";
const FORUM = "100000000000000301";
const STRICT_FORUM = "100000000000000302";
const MEDIA = "100000000000000303";
const LIVE = "400000000000000001";
const NEWS = "400000000000000002";
const BOT = "500000000000000001";
/** The Discord account that added the bot. */
const ME = "500000000000000002";

const text = (id: string, type = 0) => ({ id, type, name: id, parent_id: null, position: 0 });
const forum = (id: string, over = {}) => ({ ...text(id, 15), available_tags: [LIVE, NEWS].map((tag) => ({ id: tag, name: tag, moderated: false })), ...over });
const FORUMS = [forum(FORUM), forum(STRICT_FORUM, { flags: 1 << 4 }), text(MEDIA, 16)];
const ready = (channels: string[], roles: string[], refused: string[] = []): ServerLook => ({
  status: "ready",
  lists: {
    readAt: 0,
    channels: [...channels.map((id) => text(id)), text(VOICE, 2), ...FORUMS],
    roles: roles.map((id) => ({ id, name: `role ${id}`, mentionable: id !== STAFF })) as never,
    whyNotGive: (id) => (refused.includes(id) ? "powerful" : null),
  },
});

let servers: string[] = [];
let looks: Record<string, ServerLook> = {};
/** What Discord says when it's asked once more. */
let looksAgain: Record<string, ServerLook> = {};
let asked = 0;

const realServers = await import("@repo/supabase/queries/discord/servers/servers");
mock.module("@repo/supabase/queries/discord/servers/servers", () => ({
  ...realServers,
  listActiveServers: async () => {
    asked++;
    return servers.map((id) => ({ server: { guild_id: id, name: id, user_id: "user-1", added_by_discord_user_id: ME } }));
  },
}));
const realLists = await import("./discord-lists");
mock.module("./discord-lists", () => ({
  ...realLists,
  lookAtServer: async (_user: string, id: string, { again = false } = {}) => (again ? looksAgain[id] : undefined) ?? looks[id],
}));
const { checkDiscordPicks } = await import("./discord-check");
Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";
const discord = fakeDiscord();
afterAll(() => discord.restore());
const MENTION_EVERYONE = String(1 << 17);
const permissionsOf = (who: string, channelId = CHANNEL) => `GET /channels/${channelId}/permissions/member/${who}`;
const may = (permissions: string) => () => Response.json({ permissions });

const START = { from: "trigger", kind: "next" } as const;
const withStep = (type: string, config: Record<string, unknown>, trigger = "twitch.raid", triggerConfig = {}): WorkflowDefinition =>
  insertStep(definitionWithTrigger(trigger, triggerConfig), START, type, config).definition;
const post = (channelId: string, ping = "") => withStep("discord.send_message", { channelId, text: "Hi", embed: null, buttons: [], ping });
const give = (roleId: string) => withStep("discord.give_role", { personFrom: "discord", memberId: "{{ event.member.id }}", roleId, days: 0, notLinked: "skip" });

const check = async (definition: WorkflowDefinition) => {
  const { issues, unanswered } = await checkDiscordPicks("user-1", definition);
  return { issues: issues.map(({ field, message }) => [field, message]), unanswered };
};
const FINE = { issues: [], unanswered: [] };

beforeEach(() => {
  servers = [HOME];
  looks = { [HOME]: ready([CHANNEL], [ROLE, STAFF], [STAFF]) };
  looksAgain = {};
  asked = 0;
  discord.answer({
    [permissionsOf(BOT)]: may(MENTION_EVERYONE),
    [permissionsOf(ME)]: may(MENTION_EVERYONE),
    [`GET /guilds/${HOME}`]: () => Response.json({ id: HOME, owner_id: "500000000000000009" }),
  });
});

test("a workflow without Discord in it asks nothing", async () => {
  expect(await check(withStep("twitch.send_chat", { message: "Hi" }))).toEqual(FINE);
  expect(asked).toBe(0);
});

describe("channels and roles", () => {
  test("the streamer's own pass, in any of their servers", async () => {
    servers = [HOME, SECOND];
    looks[SECOND] = ready(["100000000000000103"], ["100000000000000203"]);
    expect(await check(post(CHANNEL, ROLE))).toEqual(FINE);
    expect(await check(post("100000000000000103"))).toEqual(FINE);
    expect(await check(give("100000000000000203"))).toEqual(FINE);
  });

  test("an id that isn't in their servers is refused at its field", async () => {
    const { issues } = await check(post("100000000000000777", "100000000000000888"));
    expect(issues.map(([field]) => field)).toEqual(["channelId", "ping"]);
    expect(issues[0]?.[1]).toContain("can't find this channel in your servers");
    expect((await check(give("100000000000000888"))).issues[0]?.[0]).toBe("roleId");
  });

  test("a voice channel can't take a message, and a forum has a step of its own", async () => {
    expect((await check(post(VOICE))).issues[0]?.[1]).toContain("isn't a text channel");
    expect((await check(post(FORUM))).issues).toEqual([["channelId", expect.stringContaining('Use the step "Make a Discord forum post"')]]);
  });

  test("a role the bot may not give is refused where it gives it, and fine to ping or to listen for", async () => {
    expect((await check(give(STAFF))).issues[0]?.[1]).toContain("can't be given out");
    expect(await check(post(CHANNEL, STAFF))).toEqual(FINE);
    expect(await check(definitionWithTrigger("discord.role_gained", { roleId: STAFF }))).toEqual(FINE);
  });

  test("a voice trigger takes a voice channel, and only that", async () => {
    const listen = (voiceId: string) => check(definitionWithTrigger("discord.voice_joined", { voiceId }));
    expect(await listen(VOICE)).toEqual(FINE);
    expect((await listen(CHANNEL)).issues).toEqual([["voiceId", expect.stringContaining("isn't a voice channel")]]);
    expect((await listen("100000000000000777")).issues[0]?.[1]).toContain("can't find this voice channel");
  });

  test("the channel or thread of the workflow itself has no id to check", async () => {
    expect(await check(withStep("discord.send_message", { channelId: "{{ event.channel.id }}", text: "Hi" }, "discord.command_used"))).toEqual(FINE);
  });

  test("a setting that doesn't count doesn't stop anything", async () => {
    const thread = withStep("discord.create_thread", { under: "message", channelId: "100000000000000777", messageId: "{{ steps.n1.messageId }}", name: "Talk" });
    expect(await check(thread)).toEqual(FINE);
  });
});

describe("when Discord doesn't answer", () => {
  test("nothing is called wrong, and the ids come back as not checked", async () => {
    looks[HOME] = { status: "not_answering" };
    const { issues, unanswered } = await check(post(CHANNEL, ROLE));
    expect(issues).toEqual([]);
    expect(unanswered).toEqual(expect.arrayContaining([CHANNEL, ROLE]));
  });

  test("one silent server is enough not to know, but what another server has is fine", async () => {
    servers = [HOME, SECOND];
    looks[SECOND] = { status: "not_answering" };
    expect(await check(post("100000000000000777"))).toEqual({ issues: [], unanswered: ["100000000000000777"] });
    expect(await check(post(CHANNEL))).toEqual(FINE);
  });
});

describe("a forum post", () => {
  const forumPost = (channelId: string, tagIds: string[] = [], ping = "") =>
    withStep("discord.create_forum_post", { channelId, title: "Hi", tagIds, text: "Hi", embed: null, buttons: [], ping });
  const GONE_TAG = "400000000000000009";

  test("goes in a forum of the streamer, with tags of that forum", async () => {
    expect(await check(forumPost(FORUM))).toEqual(FINE);
    expect(await check(forumPost(STRICT_FORUM, [LIVE, NEWS]))).toEqual(FINE);
  });

  test("a text channel, a media channel and somebody else's forum each say why not", async () => {
    expect((await check(forumPost(CHANNEL))).issues).toEqual([["channelId", expect.stringContaining('"Send a Discord message" for this channel')]]);
    expect((await check(forumPost(MEDIA))).issues).toEqual([["channelId", expect.stringContaining("media channel, where every post needs a picture")]]);
    expect((await check(forumPost("100000000000000777", [LIVE]))).issues).toEqual([["channelId", expect.stringContaining("can't find this forum in your servers")]]);
  });

  test("a deleted tag is said once, at the tags", async () => {
    expect((await check(forumPost(FORUM, [LIVE, GONE_TAG, "400000000000000008"]))).issues).toEqual([["tagIds", expect.stringContaining("was deleted in Discord")]]);
  });

  test("a forum that demands a tag gets one before the workflow goes on", async () => {
    expect((await check(forumPost(STRICT_FORUM))).issues).toEqual([["tagIds", expect.stringContaining("needs a tag")]]);
  });

  test("while Discord doesn't answer the forum and its tags are both not checked", async () => {
    looks[HOME] = { status: "not_answering" };
    expect(await check(forumPost(FORUM, [LIVE]))).toEqual({ issues: [], unanswered: [FORUM, LIVE] });
  });
});

describe("a ping", () => {
  const issuesOf = async (ping: string, channelId = CHANNEL) => (await check(post(channelId, ping))).issues;

  test("of everyone or here passes when the bot and the account that added it may", async () => {
    expect(await check(post(CHANNEL, "everyone"))).toEqual(FINE);
    expect(await check(post(CHANNEL, "here"))).toEqual(FINE);
  });

  test("is refused at its field when that account may not ping everyone itself", async () => {
    discord.but({ [permissionsOf(ME)]: may("0") });
    expect(await issuesOf("everyone")).toEqual([["ping", expect.stringContaining("Your Discord account can't ping @everyone")]]);
    // The owner of the server always may.
    discord.but({ [`GET /guilds/${HOME}`]: () => Response.json({ id: HOME, owner_id: ME }) });
    expect(await issuesOf("everyone")).toEqual([]);
  });

  test("doesn't call the channel deleted when that account left the server", async () => {
    discord.but({ [permissionsOf(ME)]: () => Response.json({ code: 10007, message: "Unknown Member" }, { status: 404 }) });
    expect(await issuesOf("everyone")).toEqual([["ping", expect.stringContaining("can't ping @everyone in that channel")]]);
  });

  test("says which permission the bot misses", async () => {
    discord.but({ [permissionsOf(BOT)]: may("0") });
    expect(await issuesOf("here")).toEqual([["ping", expect.stringContaining("The bot can't ping @here there yet")]]);
    expect(await issuesOf(STAFF)).toEqual([["ping", expect.stringContaining("Allow anyone to @mention this role")]]);
    expect(await issuesOf(ROLE)).toEqual([]);
  });

  test("of a role of another server than the channel's is refused, also when that server is theirs", async () => {
    servers = [HOME, SECOND];
    looks[SECOND] = ready(["100000000000000103"], ["100000000000000203"]);
    expect(await issuesOf("100000000000000203")).toEqual([["ping", expect.stringContaining("isn't in the server of the channel")]]);
  });

  test("isn't called wrong when Discord doesn't answer, but comes back as not checked", async () => {
    discord.but({ [permissionsOf(ME)]: () => new Response("", { status: 503 }) });
    expect(await check(post(CHANNEL, "everyone"))).toEqual({ issues: [], unanswered: [`everyone in ${CHANNEL}`] });
  });

  test("in the channel of the workflow itself can only be checked when it runs", async () => {
    const reply = withStep("discord.send_message", { channelId: "{{ event.channel.id }}", text: "Hi", ping: "everyone" }, "discord.command_used");
    expect(await check(reply)).toEqual(FINE);
    expect(discord.calls).toEqual([]);
  });

  test("that two steps share is looked up once", async () => {
    const first = post(CHANNEL, "everyone");
    const both = insertStep(first, { from: first.nodes.at(-1)!.id, kind: "next" }, "discord.send_message", { channelId: CHANNEL, text: "Again", ping: "everyone" }).definition;
    discord.but({ [permissionsOf(BOT)]: may("0") });
    expect((await check(both)).issues.map(([field]) => field)).toEqual(["ping", "ping"]);
    expect(discord.asked().filter((path) => path === permissionsOf(BOT))).toHaveLength(1);
  });
});

test("a no is asked once more first: the channel may be new", async () => {
  looksAgain[HOME] = ready([CHANNEL, "100000000000000104"], [ROLE]);
  expect(await check(post("100000000000000104"))).toEqual(FINE);
});

test("a server the streamer can't manage any more says what to do", async () => {
  looks[HOME] = { status: "stopped", text: "Add the bot again." };
  expect((await check(post(CHANNEL))).issues[0]?.[1]).toContain("Add the bot again.");
});

describe("the server of a step", () => {
  const joined = (serverId: string) => definitionWithTrigger("discord.member_joined", { serverId });
  const event = (serverId: string, trigger = "twitch.raid") =>
    withStep("discord.create_event", { name: "Stream", when: { days: [1], time: "20:00", timeZone: "UTC" }, serverId }, trigger);

  test("has to be one of theirs", async () => {
    expect(await check(joined(HOME))).toEqual(FINE);
    expect(await check(joined(""))).toEqual(FINE);
    expect((await check(joined("100000000000009999"))).issues[0]?.[0]).toBe("serverId");
  });

  test("has to be picked for an event with more than one server, unless Discord started the workflow", async () => {
    expect(await check(event(""))).toEqual(FINE);
    servers = [HOME, SECOND];
    looks[SECOND] = ready([], []);
    expect((await check(event(""))).issues[0]?.[1]).toContain("more than one Discord server");
    expect(await check(event(SECOND))).toEqual(FINE);
    expect(await check(event("", "discord.member_joined"))).toEqual(FINE);
  });
});
