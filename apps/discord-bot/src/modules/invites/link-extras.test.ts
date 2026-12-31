import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createMessage } from "@repo/discord-message";
import type { Client, GuildMember } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { letEmbed, posted, resetMessages } from "@/test/fake-messages";
import { linkServer } from "@/test/fill-server";

// What an invite link does for who comes in through it. The tracker isn't here:
// a test says itself when it is known who used which link.

const { memberJoined, memberThroughRules } = await import("@/modules/welcome/arrivals");
const { dropServerAccess } = await import("@/modules/servers/access");
const { forgetTakenRoles } = await import("@/modules/roles/open-role");
const { forgetKnownProblems } = await import("@/modules/welcome/problems");
const { forgetLinkExtras, lastArrivalsDone } = await import("./link-extras");
const { checkLinkRoles } = await import("./link-role");
const { inviteCodeOf, linkDecided } = await import("./member-link");

const SERVER = "10000000000000006";
const ids = bot.idsIn(SERVER);
const LINK_ROLE = `${SERVER}21`;
const RULES = "33333333-3333-4333-8333-333333333333";

let client: Client<true>;
/** Every join has its own moment, all of them just now. */
let moment = Date.now();

const SETTINGS = {
  welcome_enabled: true,
  welcome_channel_id: ids.general as string | null,
  welcome_message: JSON.parse(JSON.stringify(createMessage([{ type: "embed", title: "", description: "Welcome {user}", color: 1, fields: [], footer: "" }]))),
  welcome_texts: ["Hello {user}"],
  join_role_enabled: true,
  join_role_id: ids.memberRole as string | null,
  live_role_id: null as string | null,
  join_role_after_rules: false,
  rules_message_id: null as string | null,
};

function addLink(code: string, extras: Row, link: Row = {}): void {
  rowsOf("discord_invite_links").push({ guild_id: SERVER, code, name: null, source: "discord", gone_at: null, ...link });
  rowsOf("discord_invite_extras").push({ guild_id: SERVER, code, role_id: null, welcome_text: null, ...extras });
}

function joins(id = bot.NEWCOMER_ID, patch: Row = {}, at = ++moment): GuildMember {
  bot.servers.get(SERVER)!.members.set(id, []);
  bot.gateway("GUILD_MEMBER_ADD", bot.memberPayload(SERVER, id, { joined_at: new Date(at).toISOString(), pending: false, ...patch }));
  return client.guilds.cache.get(SERVER)!.members.cache.get(id)!;
}
const usedLink = (member: GuildMember, code: string | null) => linkDecided(SERVER, { discordUserId: member.id, joinedAt: member.joinedAt!, code, sameMoment: 1 });
/** As the tracker saved it, maybe before the bot restarted. */
const savedLink = (member: GuildMember, code: string | null) =>
  rowsOf("discord_invite_joins").push({ guild_id: SERVER, discord_user_id: member.id, code, joined_at: member.joinedAt!.toISOString(), left_at: null });

const texts = () => posted.map(({ body }) => (body.embeds as { description: string }[])[0]!.description);
const withLinkRole = () => bot.membersWith(SERVER, LINK_ROLE);
const problems = () => rowsOf("discord_server_problems").map((row) => `${row.subject_id}:${row.code}`);

beforeAll(async () => {
  client = await bot.startQuietBot();
});
beforeEach(async () => {
  await bot.settle();
  bot.resetBot();
  resetMessages();
  for (const forget of [dropServerAccess, forgetLinkExtras, forgetTakenRoles, forgetKnownProblems]) forget(SERVER);
  bot.inServer(SERVER);
  linkServer(SERVER);
  letEmbed(SERVER, true);
  bot.gateway("GUILD_ROLE_CREATE", { guild_id: SERVER, role: bot.rolePayload(LINK_ROLE, 0n) });
  await bot.settle();
  bot.forgetTraces();
});

describe("somebody comes in through a link", () => {
  test("with a role and a text: they get both, next to the role for new members", async () => {
    addLink("bio", { role_id: LINK_ROLE, welcome_text: "Hi {user} from Instagram" });
    const member = joins();
    const received = memberJoined(member, SETTINGS);
    await bot.settle();
    expect(posted).toEqual([]);
    expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([member.id]);

    usedLink(member, "bio");
    await received;
    await bot.settle();
    expect(texts()).toEqual([`Hi <@${member.id}> from Instagram`]);
    expect(posted[0]!.channelId).toBe(ids.general);
    expect(withLinkRole()).toEqual([member.id]);
    expect(problems()).toEqual([]);
    expect(bot.reported).toEqual([]);
  });

  test("another link, or one nobody knows: the usual welcome and no extra role", async () => {
    addLink("bio", { role_id: LINK_ROLE, welcome_text: "Hi" });
    for (const [id, code] of [[bot.NEWCOMER_ID, "panel"], [bot.OTHER_ID, null]] as const) {
      const member = joins(id);
      usedLink(member, code);
      await memberJoined(member, SETTINGS);
    }
    await bot.settle();
    expect(texts()).toHaveLength(2);
    expect(texts()).not.toContain("Hi");
    expect(withLinkRole()).toEqual([]);
  });

  test("two people at once each get what comes with their own link", async () => {
    addLink("bio", { welcome_text: "From bio" });
    addLink("panel", { role_id: LINK_ROLE, welcome_text: "From panel" });
    const [one, two] = [joins(bot.NEWCOMER_ID), joins(bot.OTHER_ID)];
    const received = Promise.all([memberJoined(one, SETTINGS), memberJoined(two, SETTINGS)]);
    await bot.settle();
    usedLink(two, "panel");
    usedLink(one, "bio");
    await received;
    await bot.settle();
    expect(texts()).toEqual(["From panel", "From bio"]);
    expect(withLinkRole()).toEqual([two.id]);
  });

  test("the welcome waits for nothing when no link has a text, and the role comes later", async () => {
    addLink("bio", { role_id: LINK_ROLE });
    const member = joins();
    await memberJoined(member, SETTINGS);
    expect(posted).toHaveLength(1);
    expect(withLinkRole()).toEqual([]);
    usedLink(member, "bio");
    await lastArrivalsDone();
    expect(withLinkRole()).toEqual([member.id]);
  });

  test("no link does anything: nobody asks which one it was", async () => {
    await memberJoined(joins(), SETTINGS);
    await lastArrivalsDone();
    expect(posted).toHaveLength(1);
    expect(reads).not.toContain("discord_invite_joins");
  });

  test("a link that is gone still counts for who came in with it: it can be for one person", async () => {
    addLink("once", { role_id: LINK_ROLE, welcome_text: "Hi" }, { gone_at: "2027-03-01T12:00:00Z" });
    const member = joins();
    usedLink(member, "once");
    await memberJoined(member, SETTINGS);
    await lastArrivalsDone();
    expect(texts()).toEqual(["Hi"]);
    expect(withLinkRole()).toEqual([member.id]);
  });

  test("nothing extra while the invite tracker is off, or for the link of a voice channel", async () => {
    addLink("bio", { role_id: LINK_ROLE, welcome_text: "Hi" }, { source: "voice" });
    addLink("panel", { role_id: LINK_ROLE, welcome_text: "Hi" });
    const first = joins();
    usedLink(first, "bio");
    await memberJoined(first, SETTINGS);
    rowsOf("discord_server_settings")[0]!.invites_enabled = false;
    dropServerAccess(SERVER);
    const second = joins(bot.OTHER_ID);
    usedLink(second, "panel");
    await memberJoined(second, SETTINGS);
    await lastArrivalsDone();
    expect(texts()).not.toContain("Hi");
    expect(texts()).toHaveLength(2);
    expect(withLinkRole()).toEqual([]);
  });

  test("the welcome goes out as usual when the database doesn't answer", async () => {
    addLink("bio", { welcome_text: "Hi" });
    outage.of = (name) => name === "discord_invite_extras";
    await memberJoined(joins(), SETTINGS);
    expect(posted).toHaveLength(1);
    expect(texts()).not.toContain("Hi");
    expect(bot.reported.map(({ area }) => area)).toContain("discord-bot invites: text of a link");
  });
});

describe("somebody who has to accept the rules first", () => {
  test("gets nothing until then, and after that both, also when the bot restarted in between", async () => {
    addLink("bio", { role_id: LINK_ROLE, welcome_text: "Hi" });
    const waits = joins(bot.NEWCOMER_ID, { pending: true }, Date.now() - 10 * 60_000);
    await memberJoined(waits, SETTINGS);
    await lastArrivalsDone();
    expect(bot.sent).toEqual([]);

    savedLink(waits, "bio");
    bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, waits.id, { joined_at: waits.joinedAt!.toISOString(), pending: false }));
    await memberThroughRules(waits, SETTINGS);
    await lastArrivalsDone();
    expect(texts()).toEqual(["Hi"]);
    expect(withLinkRole()).toEqual([waits.id]);
  });

  test("the role also waits for the button under the rules, while the join role does", async () => {
    addLink("bio", { role_id: LINK_ROLE });
    const waitsForButton = { ...SETTINGS, join_role_after_rules: true, rules_message_id: RULES };
    const member = joins();
    usedLink(member, "bio");
    await memberJoined(member, waitsForButton);
    await lastArrivalsDone();
    expect(withLinkRole()).toEqual([]);
    await memberJoined(member, { ...waitsForButton, join_role_enabled: false });
    await lastArrivalsDone();
    expect(withLinkRole()).toEqual([member.id]);
  });
});

describe("which link it was", () => {
  const arrival = (at: number) => ({ guildId: SERVER, discordUserId: bot.NEWCOMER_ID, joinedAt: new Date(at) });

  test("isn't waited for longer than asked, and is then unknown", async () => {
    expect(await inviteCodeOf(arrival(++moment), 5)).toBeNull();
  });

  test("of an earlier visit says nothing about this one", async () => {
    const [before, now] = [arrival(++moment), arrival(++moment)];
    linkDecided(SERVER, { ...before, code: "bio", sameMoment: 1 });
    expect(await inviteCodeOf(before, 5)).toBe("bio");
    expect(await inviteCodeOf(now, 5)).toBeNull();
  });
});

describe("for the dashboard", () => {
  test("a role that can't be given shows with its link, until it is put right", async () => {
    addLink("bio", { role_id: ids.managerRole }, { name: "Instagram" });
    addLink("panel", { role_id: LINK_ROLE });
    addLink("old", { role_id: "1" }, { gone_at: "2027-03-01T12:00:00Z" });
    const guild = client.guilds.cache.get(SERVER)!;
    await checkLinkRoles(guild, null);
    expect(problems()).toEqual(["bio:role_too_powerful"]);
    expect(rowsOf("discord_server_problems")[0]!.detail).toStartWith('Invite link "Instagram": This role can do too much');

    await checkLinkRoles(guild, LINK_ROLE);
    expect(problems()).toEqual(["bio:role_too_powerful", "panel:role_from_twitch"]);

    rowsOf("discord_invite_extras").length = 0;
    forgetLinkExtras(SERVER);
    await checkLinkRoles(guild, null);
    expect(problems()).toEqual([]);
  });

  test("it also shows when somebody comes in", async () => {
    addLink("bio", { role_id: ids.managerRole });
    const member = joins();
    usedLink(member, "bio");
    await memberJoined(member, SETTINGS);
    await lastArrivalsDone();
    expect(problems()).toEqual(["bio:role_too_powerful"]);
    expect(bot.membersWith(SERVER, ids.managerRole)).toEqual([]);
  });
});
