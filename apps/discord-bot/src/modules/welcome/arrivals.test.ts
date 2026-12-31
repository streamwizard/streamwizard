import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BOT_ID,
  discordAnswers,
  gateway,
  idsIn,
  inServer,
  memberPayload,
  membersWith,
  NEWCOMER_ID,
  reported,
  resetBot,
  sent,
  servers,
  settle,
  startQuietBot,
} from "@/test/fake-bot";
import { outage, rowsOf, writes } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";
import { letEmbed, messageAnswers, posted, refusal, resetMessages } from "@/test/fake-messages";
import { banner, createMessage, type ElementDraft, type EmbedDraft } from "@repo/discord-message";
import type { Client, GuildMember } from "discord.js";

const { memberJoined, memberThroughRules, gotThroughRules, checkWelcome } = await import("./arrivals");
const { checkJoinRole } = await import("./join-role");
const { dropServerAccess } = await import("@/modules/servers/access");
const { forgetKnownProblems } = await import("./problems");
const { forgetTakenRoles } = await import("@/modules/roles/open-role");

const SERVER = "10000000000000005";
const ids = idsIn(SERVER);
const LIVE_ROLE = `${SERVER}77`;

const embed = (patch: Partial<EmbedDraft> = {}): EmbedDraft => ({
  type: "embed",
  title: "Hi",
  description: "Welcome {user}",
  color: 1,
  fields: [],
  footer: "",
  ...patch,
});
const design = (...elements: ElementDraft[]) => JSON.parse(JSON.stringify(createMessage(elements)));
const settings = (patch: object = {}) => ({
  welcome_enabled: true,
  welcome_channel_id: ids.general as string | null,
  welcome_message: design(embed()),
  welcome_texts: [] as string[],
  join_role_enabled: false,
  join_role_id: ids.memberRole as string | null,
  live_role_id: LIVE_ROLE as string | null,
  join_role_after_rules: false,
  rules_message_id: null as string | null,
  ...patch,
});
const problems = () => rowsOf("discord_server_problems").map((row) => `${row.feature}:${row.code}`);

let client: Client<true>;
let nextJoin = 0;

/** Somebody joins, as Discord tells the bot. Every join has its own moment. */
function join(userId = NEWCOMER_ID, patch: Record<string, unknown> = {}): GuildMember {
  servers.get(SERVER)!.members.set(userId, []);
  const joined_at = new Date(Date.UTC(2026, 11, 24, 12, 0, nextJoin++)).toISOString();
  gateway("GUILD_MEMBER_ADD", memberPayload(SERVER, userId, { joined_at, pending: false, ...patch }));
  return client.guilds.cache.get(SERVER)!.members.cache.get(userId)!;
}

beforeAll(async () => {
  client = await startQuietBot();
});
beforeEach(async () => {
  await settle();
  resetBot();
  resetMessages();
  forgetKnownProblems(SERVER);
  forgetTakenRoles(SERVER);
  inServer(SERVER);
  letEmbed(SERVER, true);
  await settle();
  sent.length = 0;
});

describe("the welcome message", () => {
  test("goes in the chosen channel and can ping only the member who joined", async () => {
    await memberJoined(
      join(),
      settings({
        welcome_message: design(embed({ description: "Welcome {user}, ask @everyone or <@70000000000000002>" })),
      }),
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]!.channelId).toBe(ids.general);
    expect(posted[0]!.body).toMatchObject({
      content: `<@${NEWCOMER_ID}>`,
      allowed_mentions: { parse: [], users: [NEWCOMER_ID] },
    });
    const text = JSON.stringify(posted[0]!.body);
    expect(text).toContain(`Welcome <@${NEWCOMER_ID}>`);
    expect(text).not.toContain("@everyone");
    expect(text).not.toContain("<@70000000000000002>");
  });

  test("a banner says their name without a ping, and the card under it pings them once", async () => {
    await memberJoined(join(), settings({ welcome_message: design(banner("Welcome {user}"), embed({ description: "Hi {user}" })) }));
    expect(posted.map(({ body }) => [body.content, body.allowed_mentions])).toEqual([
      [undefined, { parse: [], users: [] }],
      [`<@${NEWCOMER_ID}>`, { parse: [], users: [NEWCOMER_ID] }],
    ]);
    const [file] = posted[0]!.body.attachments as { description: string }[];
    expect(file!.description).toMatch(/^Welcome user-\d+$/);
  });

  test("shows their picture and what we know about their account", async () => {
    const message = design(embed({ picture: "member", description: "{name}, {username}, our {member_number}" }), embed({ picture: "server" }));
    await memberJoined(join(), settings({ welcome_message: message }));
    const [first, second] = posted[0]!.body.embeds as { description: string; thumbnail?: { url: string } }[];
    expect(first!.thumbnail?.url).toStartWith("https://cdn.discordapp.com/");
    expect(first!.description).toMatch(/^user-\d+, user-\d+, our \d+(st|nd|rd|th)$/);
    // This server has no icon.
    expect(second!.thumbnail).toBeUndefined();
  });

  test("shows a picture from the owner's media library, and refuses one from somebody else's", async () => {
    linkServer(SERVER);
    dropServerAccess(SERVER);
    const from = (owner: string) => ({ url: `https://cdn.streamwizard.test/assets/${owner}/staging/1/a.png` });
    await memberJoined(join(), settings({ welcome_message: design(embed({ image: from(`owner-of-${SERVER}`) })) }));
    expect(posted[0]!.body.embeds).toMatchObject([{ image: from(`owner-of-${SERVER}`) }]);
    await memberJoined(join(), settings({ welcome_message: design(embed({ image: from("somebody-else") })) }));
    expect(posted).toHaveLength(1);
    expect(problems()).toEqual(["welcome:message_refused"]);
  });

  test("with more texts everybody gets one of them, never the one before again", async () => {
    const texts = ["Hey {user}", "{user} is here"];
    const message = design(embed({ description: "Welcome {user}" }), embed({ description: "Read the rules" }));
    // They are picked at random. With 12 joins one of them never came up in 1 of 1,000 runs.
    for (let i = 0; i < 40; i++) await memberJoined(join(), settings({ welcome_message: message, welcome_texts: texts }));
    const said = posted.map(({ body }) => (body.embeds as { description: string }[])[0]!.description.replace(/<@\d+>/, "{user}"));
    expect([...new Set(said)].sort()).toEqual(["Hey {user}", "Welcome {user}", "{user} is here"]);
    expect(said.filter((text, i) => text === said[i - 1])).toEqual([]);
    expect(posted.every(({ body }) => (body.embeds as { description: string }[])[1]!.description === "Read the rules")).toBe(true);
  });

  test("without {user} in it nobody is pinged", async () => {
    await memberJoined(join(), settings({ welcome_message: design(embed({ description: "Somebody new is here" })) }));
    expect(posted[0]!.body).not.toHaveProperty("content");
    expect(posted[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
  });

  test("in two messages the member is pinged by the first that names them, once", async () => {
    const long = "x".repeat(3500);
    const message = design(
      embed({ title: "Server news", description: long }),
      embed({ description: `${long} {user}` }),
      embed({ description: `${long} {user}` }),
    );
    await memberJoined(join(), settings({ welcome_message: message }));
    expect(posted.map(({ body }) => [body.content, body.allowed_mentions])).toEqual([
      [undefined, { parse: [], users: [] }],
      [`<@${NEWCOMER_ID}>`, { parse: [], users: [NEWCOMER_ID] }],
      [undefined, { parse: [], users: [] }],
    ]);
  });

  test("two copies of the bot that hear about one join leave one welcome", async () => {
    const member = join();
    await Promise.all([memberJoined(member, settings()), memberJoined(member, settings())]);
    expect(sent.filter(({ method }) => method === "POST")).toHaveLength(2);
    expect(posted).toHaveLength(1);
  });

  test("somebody who leaves and joins again is welcomed again", async () => {
    await memberJoined(join(), settings());
    await memberJoined(join(), settings());
    expect(posted).toHaveLength(2);
  });

  test("a bot, or a switch that is off, gets no welcome and no role", async () => {
    const bot = join();
    bot.user.bot = true;
    await memberJoined(bot, settings({ join_role_enabled: true }));
    bot.user.bot = false;
    await memberJoined(join(), settings({ welcome_enabled: false }));
    expect(sent).toEqual([]);
  });

  test("a raid gets a limited number of welcomes, and who left meanwhile none", async () => {
    const joins = Array.from({ length: 40 }, (_, i) => join(`7000000000000010${String(i).padStart(2, "0")}`));
    const waiting = joins.map((member) => memberJoined(member, settings()));
    gateway("GUILD_MEMBER_REMOVE", {
      guild_id: SERVER,
      user: { id: joins[5]!.id, username: "x", discriminator: "0", avatar: null },
    });
    await Promise.all(waiting);
    expect(posted).toHaveLength(19);
    expect(JSON.stringify(posted)).not.toContain(joins[5]!.id);

    await memberJoined(join(), settings());
    expect(posted).toHaveLength(20);
  });
});

describe("somebody who still has to accept the rules", () => {
  test("gets the welcome and the role once they are through", async () => {
    const on = settings({ join_role_enabled: true });
    const member = join(NEWCOMER_ID, { pending: true });
    await memberJoined(member, on);
    expect(sent).toEqual([]);

    const before = Object.assign(Object.create(Object.getPrototypeOf(member)), member) as GuildMember;
    gateway(
      "GUILD_MEMBER_UPDATE",
      memberPayload(SERVER, NEWCOMER_ID, { pending: false, joined_at: member.joinedAt!.toISOString() }),
    );
    expect(gotThroughRules(before, member)).toBe(true);
    await memberThroughRules(member, on);
    expect(posted).toHaveLength(1);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([NEWCOMER_ID]);
  });

  test("another change, or one of somebody the bot didn't know yet, isn't getting through", () => {
    const member = join();
    expect(gotThroughRules(member, member)).toBe(false);
    const unknown = Object.assign(Object.create(Object.getPrototypeOf(member)), member, { pending: null });
    expect(gotThroughRules(unknown, member)).toBe(false);
  });
});

describe("the join role", () => {
  const on = settings({ welcome_enabled: false, join_role_enabled: true });

  test("is marked as our own change before it is given", async () => {
    let markedFirst = false;
    messageAnswers.with = (method, path) => {
      if (method === "PUT" && path.includes("/roles/"))
        markedFirst = rowsOf("discord_role_marks").some((row) => row.role_id === ids.memberRole);
      return null;
    };
    await memberJoined(join(), on);
    expect(markedFirst).toBe(true);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([NEWCOMER_ID]);
  });

  test("waits when they have to agree to the rules first, but not once the rules were deleted", async () => {
    await memberJoined(join(), { ...on, join_role_after_rules: true, rules_message_id: "rules" });
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    await memberJoined(join(), { ...on, join_role_after_rules: true, rules_message_id: null });
    expect(membersWith(SERVER, ids.memberRole)).toEqual([NEWCOMER_ID]);
  });

  test("the dashboard hears when the rules they have to agree to aren't in Discord", async () => {
    const waits = { ...on, join_role_after_rules: true, rules_message_id: "rules" };
    const row = { id: "rules", guild_id: SERVER, draft: {}, published: null, channel_id: null, message_ids: [] as string[] };
    rowsOf("discord_built_messages").push(row);
    await checkJoinRole(client.guilds.cache.get(SERVER)!, waits);
    expect(problems()).toEqual(["join_role:rules_not_posted"]);
    row.message_ids = ["1"];
    await checkJoinRole(client.guilds.cache.get(SERVER)!, waits);
    expect(problems()).toEqual([]);
  });

  test("isn't given when it can't be marked", async () => {
    outage.of = (name) => name === "discord_role_marks";
    await memberJoined(join(), on);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(reported.map(({ area }) => area)).toEqual(["discord-bot welcome: join role"]);
  });

  test.each([
    ["can manage the server by now", { join_role_id: ids.managerRole }, "role_too_powerful"],
    ["was deleted", { join_role_id: `${SERVER}99` }, "role_gone"],
    ["is the bot's own", { join_role_id: ids.botRole }, "role_managed"],
    ["is the live role", { live_role_id: ids.memberRole }, "role_from_twitch"],
    ["was never chosen", { join_role_id: null }, "no_role_chosen"],
  ])("a role that %s goes to nobody, and the dashboard says so", async (_what, patch, code) => {
    await memberJoined(join(), { ...on, ...patch });
    expect(sent).toEqual([]);
    expect(problems()).toEqual([`join_role:${code}`]);
  });

  test("a role that a Twitch rule gives goes to nobody else", async () => {
    rowsOf("discord_role_rules").push({ id: "rule", guild_id: SERVER, kind: "subscriber", role_id: ids.memberRole });
    await memberJoined(join(), on);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(problems()).toEqual(["join_role:role_from_twitch"]);
  });

  test("a role of ticket staff goes to nobody", async () => {
    rowsOf("discord_ticket_settings").push({ guild_id: SERVER, staff_role_id: ids.memberRole });
    await memberJoined(join(), on);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(problems()).toEqual(["join_role:role_reserved"]);
  });

  test("a failed read of the rules isn't a yes or a problem", async () => {
    outage.of = (name) => name === "discord_role_rules";
    await memberJoined(join(), on);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(problems()).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  test("a welcome still goes out when the role can't be given", async () => {
    messageAnswers.with = (_method, path) => (path.includes("/roles/") ? refusal(403, 50013) : null);
    await memberJoined(join(), settings({ join_role_enabled: true }));
    expect(posted).toHaveLength(1);
    expect(problems()).toEqual(["join_role:bot_cannot_manage_roles"]);
  });

  test("the bot itself isn't given a role", () => expect(membersWith(SERVER, ids.memberRole)).not.toContain(BOT_ID));
});

describe("what the streamer has to put right", () => {
  test.each([
    ["nothing was saved", { welcome_message: null }, "no_message"],
    ["no channel is chosen", { welcome_channel_id: null }, "no_channel"],
    ["the channel isn't one for messages", { welcome_channel_id: ids.lobby }, "channel_gone"],
    [
      "it has a button of StreamWizard's own server",
      {
        welcome_message: design(embed(), {
          type: "buttons",
          buttons: [{ kind: "action", label: "Link", action: "link_account", style: "primary" }],
        }),
      },
      "message_refused",
    ],
  ])("%s", async (_what, patch, code) => {
    await checkWelcome(client.guilds.cache.get(SERVER)!, settings(patch));
    expect(problems()).toEqual([`welcome:${code}`]);
    expect(sent).toEqual([]);
  });

  test("a deleted channel is a problem, and an answer that says nothing isn't", async () => {
    const usual = discordAnswers.with;
    discordAnswers.with = (method, path) => (path === `/channels/${SERVER}98` ? refusal(404, 10003) : (usual?.(method, path) ?? null));
    await memberJoined(join(), settings({ welcome_channel_id: `${SERVER}98` }));
    expect(problems()).toEqual(["welcome:channel_gone"]);

    rowsOf("discord_server_problems").length = 0;
    forgetKnownProblems(SERVER);
    messageAnswers.with = (method) => (method === "POST" ? refusal(500, 0) : null);
    await memberJoined(join(), settings());
    expect(problems()).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  test("the check names a permission that is missing", async () => {
    letEmbed(SERVER, false);
    await checkWelcome(client.guilds.cache.get(SERVER)!, settings());
    expect(rowsOf("discord_server_problems")).toEqual([
      expect.objectContaining({
        code: "missing_permission",
        detail: expect.stringContaining("Give it Embed Links there"),
      }),
    ]);
    letEmbed(SERVER, true);
    await checkWelcome(client.guilds.cache.get(SERVER)!, settings());
    expect(problems()).toEqual([]);
  });

  test("a problem is written once, and goes with the next welcome that works", async () => {
    const guild = client.guilds.cache.get(SERVER)!;
    messageAnswers.with = (method) => (method === "POST" ? refusal(403, 50013) : null);
    await memberJoined(join(), settings());
    expect(problems()).toEqual(["welcome:missing_permission"]);
    await memberJoined(join(), settings());
    expect(writes.filter((line) => line.endsWith("discord_server_problems"))).toHaveLength(1);

    messageAnswers.with = null;
    await memberJoined(join(), settings());
    expect(problems()).toEqual([]);

    await checkJoinRole(guild, settings({ join_role_enabled: true, join_role_id: null }));
    expect(problems()).toEqual(["join_role:no_role_chosen"]);
    await checkJoinRole(guild, settings({ join_role_enabled: true }));
    expect(problems()).toEqual([]);
  });
});
