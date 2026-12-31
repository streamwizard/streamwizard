import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import { functions, outage, rowsOf, writes } from "@/test/fake-database";
import {
  discordAnswers,
  forgetTraces,
  gateway,
  idsIn,
  inServer,
  MEMBER_ID,
  memberPayload,
  membersWith,
  NEWCOMER_ID,
  OTHER_ID,
  OWN_SERVER,
  reported,
  resetBot,
  rolePayload,
  servers,
  settle,
  startBot,
} from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";

// The tracker in the real bot: Discord's events come in, Discord's lists are
// asked for, and the rows are what the dashboard reads.

const client = await startBot();
const { inviteTracker } = await import("./live-tracker");
const { checkInvites } = await import("./checks");
const { invitesFeature } = await import("./feature");
const { dropServerAccess } = await import("@/modules/servers/access");
const { voiceInviteMade } = await import("./invite-event");
const { countMissedLeaves, expectMissedLeaves } = await import("./missed-leaves");
const { readMemberList } = await import("@/modules/members/member-list");

let nextServer = 40;
let guildId: string;
/** What Discord answers for the server's links, and how often it was asked. */
let listed: Record<string, unknown>[] | Response;
let vanity: { code: string; uses: number } | null;
let asked: string[];
/** How often Discord was asked for the server's member list, and what it answers instead of the list. */
let memberLists: number;
let noMemberList: Response | null;
let now = Date.parse("2027-03-01T18:00:00.000Z");
let sleeping: ReturnType<typeof spyOn>;
let sleeps = 0;

beforeAll(() => {
  // Waiting takes no time, and the clock says it did.
  sleeping = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
    sleeps++;
    setSystemTime((now += Number(ms)));
    await new Promise((resolve) => setImmediate(resolve));
  });
});
afterAll(() => {
  sleeping.mockRestore();
  setSystemTime();
});

const invite = (code: string, uses: number, patch: Record<string, unknown> = {}) => ({
  code,
  uses,
  max_uses: 0,
  max_age: 0,
  temporary: false,
  channel: { id: idsIn(guildId).general, name: "general", type: 0 },
  inviter: { id: MEMBER_ID, username: "mod" },
  created_at: "2027-02-01T00:00:00.000Z",
  expires_at: null,
  ...patch,
});

const ONLY_INVITES = { welcome_enabled: false, join_role_enabled: false, voice_enabled: false };

/** A streamer's server with the tracker on. Every test has its own, since the bot remembers what it knows of one. */
function begin(switches: Record<string, unknown> = {}, patch: Record<string, unknown> = {}): void {
  inServer(guildId);
  servers.get(guildId)!.members.set(NEWCOMER_ID, []);
  linkServer(guildId, patch, { ...ONLY_INVITES, ...switches });
}
const mayManage = (allowed: boolean) => {
  const { botRole } = idsIn(guildId);
  const bits = allowed ? PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageChannels : PermissionFlagsBits.ManageChannels;
  gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: rolePayload(botRole, bits) });
};
const joinedAt = () => new Date(now).toISOString();
const joins = (id = NEWCOMER_ID, patch: Record<string, unknown> = {}) =>
  gateway("GUILD_MEMBER_ADD", { ...memberPayload(guildId, id, { joined_at: joinedAt() }), ...patch });
const leaves = (id = NEWCOMER_ID) => gateway("GUILD_MEMBER_REMOVE", { guild_id: guildId, user: { id, username: "x", discriminator: "0", avatar: null } });

/** Until the tracker has nothing left to do. */
async function done(): Promise<void> {
  for (let before = -1; before !== sleeps; ) {
    before = sleeps;
    await settle();
  }
}
/** A round of the regular checks, up to the answer. */
async function check(): Promise<void> {
  await checkInvites(client, new AbortController().signal);
  await done();
}
const joinRows = () => rowsOf("discord_invite_joins").map(({ code, discord_user_id, left_at }) => ({ code, who: discord_user_id, left: left_at != null }));
const linkRows = () => Object.fromEntries(rowsOf("discord_invite_links").map((row) => [row.code, row]));
const problems = () => rowsOf("discord_server_problems").map((row) => row.code);

beforeEach(async () => {
  resetBot();
  guildId = `900000000000000${nextServer++}`;
  setSystemTime(now);
  listed = [];
  vanity = null;
  asked = [];
  memberLists = 0;
  noMemberList = null;
  discordAnswers.with = (method, path) => {
    if (method !== "GET" || !path.startsWith(`/guilds/${guildId}/`)) return null;
    // The first page: a list is asked for in parts.
    if (/\/members\?.*after=0$/.test(path)) {
      memberLists++;
      return noMemberList;
    }
    if (path.endsWith("/invites")) {
      asked.push("invites");
      return listed instanceof Response ? listed.clone() : Response.json(listed);
    }
    if (path.endsWith("/vanity-url")) {
      asked.push("vanity");
      return Response.json(vanity ?? { code: null, uses: 0 });
    }
    return null;
  };
});
afterEach(async () => {
  inviteTracker.forget(guildId);
  dropServerAccess(guildId);
  await done();
});

describe("the invite tracker in the bot", () => {
  it("saves the links when it is switched on, and then who came in through which", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4), invite("panel", 9), invite("guests", 3, { flags: 1 })];
    await invitesFeature.start!(client.guilds.cache.get(guildId)!);
    await done();
    expect(linkRows()).toMatchObject({ bio: { last_uses: 4, inviter_discord_user_id: MEMBER_ID }, panel: { last_uses: 9 } });
    expect(linkRows().guests).toBeUndefined();

    joins();
    listed = [invite("bio", 5), invite("panel", 9)];
    await done();
    expect(joinRows()).toEqual([{ code: "bio", who: NEWCOMER_ID, left: false }]);

    leaves();
    await done();
    expect(joinRows()).toEqual([{ code: "bio", who: null, left: true }]);
    expect(reported).toEqual([]);
  });

  it("gives who came in the role of their link as soon as it is known", async () => {
    begin();
    const mayGiveRoles = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles;
    gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: rolePayload(idsIn(guildId).botRole, mayGiveRoles) });
    listed = [invite("bio", 4)];
    await check();
    // The column's default.
    rowsOf("discord_invite_links")[0]!.source = "discord";
    rowsOf("discord_invite_extras").push({ guild_id: guildId, code: "bio", role_id: idsIn(guildId).memberRole, welcome_text: null });
    joins();
    listed = [invite("bio", 5)];
    await done();
    expect(membersWith(guildId, idsIn(guildId).memberRole)).toEqual([NEWCOMER_ID]);
    expect(reported).toEqual([]);
  });

  it("counts two people who joined in the same millisecond, also when one is gone right away", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4)];
    await check();
    const moment = joinedAt();
    for (const id of [NEWCOMER_ID, OTHER_ID]) joins(id, { joined_at: moment });
    leaves();
    listed = [invite("bio", 6)];
    await done();
    expect(joinRows()).toEqual([
      { code: "bio", who: null, left: true },
      { code: "bio", who: OTHER_ID, left: false },
    ]);
  });

  it("counts who came in and left in the same moment as gone, also when our clock is behind", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4)];
    await check();
    joins(NEWCOMER_ID, { joined_at: new Date(now + 60_000).toISOString() });
    leaves();
    listed = [invite("bio", 5)];
    await done();
    expect(joinRows()).toEqual([{ code: "bio", who: null, left: true }]);
  });

  it("counts two people who came in together for both links, and nobody by name", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4), invite("panel", 9)];
    await check();
    const crowds: unknown[] = [];
    functions.save_discord_invite_crowd = (args) => crowds.push(args) > 0;
    const moment = joinedAt();
    for (const id of [NEWCOMER_ID, OTHER_ID]) joins(id, { joined_at: moment });
    listed = [invite("bio", 5), invite("panel", 10)];
    await done();
    expect(joinRows()).toEqual([
      { code: null, who: NEWCOMER_ID, left: false },
      { code: null, who: OTHER_ID, left: false },
    ]);
    expect(crowds).toEqual([{ p_guild_id: guildId, p_joined_at: [moment, moment], p_links: { bio: 1, panel: 1 } }]);
    expect(reported).toEqual([]);
  });

  it("counts the use it saw when two people came in together and one of them had no link", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4)];
    await check();
    const crowds: unknown[] = [];
    functions.save_discord_invite_crowd = (args) => crowds.push(args) > 0;
    const moment = joinedAt();
    for (const id of [NEWCOMER_ID, OTHER_ID]) joins(id, { joined_at: moment });
    listed = [invite("bio", 5)];
    await done();
    expect(joinRows().map(({ code }) => code)).toEqual([null, null]);
    expect(crowds).toEqual([{ p_guild_id: guildId, p_joined_at: [moment, moment], p_links: { bio: 1 } }]);
    expect(reported).toEqual([]);
  });

  it("counts somebody who is back at once as gone and then here", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4)];
    await check();
    joins();
    listed = [invite("bio", 5)];
    await done();

    // The bot has to ask again whose server it is, and that takes a moment.
    dropServerAccess(guildId);
    leaves();
    setSystemTime(++now);
    joins();
    listed = [invite("bio", 6)];
    await done();
    expect(joinRows()).toEqual([
      { code: "bio", who: null, left: true },
      { code: "bio", who: NEWCOMER_ID, left: false },
    ]);
  });

  it("asks for the server's own address only when it has one", async () => {
    begin();
    mayManage(true);
    await check();
    expect(asked).toEqual(["invites"]);

    client.guilds.cache.get(guildId)!.vanityURLCode = "ourserver";
    vanity = { code: "ourserver", uses: 812 };
    await check();
    joins();
    vanity = { code: "ourserver", uses: 813 };
    await done();
    expect(joinRows()).toMatchObject([{ code: "ourserver" }]);
    expect(linkRows().ourserver).toMatchObject({ source: "vanity" });
  });

  it("says what is missing without Manage Server, guesses nothing, and goes on once it has it", async () => {
    begin();
    mayManage(false);
    await invitesFeature.start!(client.guilds.cache.get(guildId)!);
    joins();
    await done();
    expect(problems()).toEqual(["missing_manage_server"]);
    expect(joinRows()).toMatchObject([{ code: null }]);
    // The bot knows what it may do, so nobody has to ask Discord.
    expect(asked).toEqual([]);

    listed = [invite("bio", 5)];
    mayManage(true);
    await done();
    expect(problems()).toEqual([]);
    expect(Object.keys(linkRows())).toEqual(["bio"]);
  });

  it("takes Discord's own no for a missing permission too", async () => {
    begin();
    mayManage(true);
    listed = Response.json({ code: 50013, message: "Missing Permissions" }, { status: 403 });
    await invitesFeature.start!(client.guilds.cache.get(guildId)!);
    await done();
    expect(problems()).toEqual(["missing_manage_server"]);
    expect(rowsOf("discord_invite_links")).toEqual([]);
  });

  it("doesn't count bots and guests", async () => {
    begin();
    mayManage(true);
    await check();
    const { user } = memberPayload(guildId, NEWCOMER_ID);
    joins(NEWCOMER_ID, { user: { ...(user as object), id: "70000000000000008", bot: true } });
    joins(NEWCOMER_ID, { user: { ...(user as object), id: "70000000000000009" }, flags: 16, joined_at: null });
    await done();
    expect(joinRows()).toEqual([]);
  });

  it("keeps a link that a voice channel's owner made apart", async () => {
    begin();
    mayManage(true);
    await check();
    gateway("INVITE_CREATE", { guild_id: guildId, channel_id: idsIn(guildId).talk, code: "voiceA", created_at: joinedAt(), max_age: 3600, max_uses: 1, temporary: false, uses: 0 });
    await voiceInviteMade(client.guilds.cache.get(guildId)!.invites.cache.get("voiceA")!);
    joins();
    gateway("INVITE_DELETE", { guild_id: guildId, channel_id: idsIn(guildId).talk, code: "voiceA" });
    await done();
    expect(joinRows()).toMatchObject([{ code: "voiceA" }]);
    expect(linkRows().voiceA).toMatchObject({ source: "voice", max_uses: 1, gone_at: expect.any(String) });
  });

  it("keeps everything when it goes off, and still counts who leaves", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4)];
    await check();
    joins();
    listed = [invite("bio", 5)];
    await done();

    rowsOf("discord_server_settings")[0]!.invites_enabled = false;
    dropServerAccess(guildId);
    await invitesFeature.update!(client.guilds.cache.get(guildId)!);
    asked = [];
    joins(MEMBER_ID);
    await done();
    expect(asked).toEqual([]);
    expect(joinRows()).toEqual([{ code: "bio", who: NEWCOMER_ID, left: false }]);
    leaves();
    await done();
    expect(joinRows()).toEqual([{ code: "bio", who: null, left: true }]);
    expect(linkRows().bio).toMatchObject({ gone_at: null });
  });

  it("starts from a new list after an outage", async () => {
    begin();
    mayManage(true);
    listed = [invite("bio", 4), invite("panel", 1)];
    await check();
    gateway("GUILD_DELETE", { id: guildId, unavailable: true });
    // Three people came in that nobody told the bot about.
    listed = [invite("bio", 7), invite("panel", 1)];
    client.guilds.cache.get(guildId)!.available = true;
    client.emit("guildAvailable", client.guilds.cache.get(guildId)!);
    await done();
    joins();
    listed = [invite("bio", 7), invite("panel", 2)];
    await done();
    expect(joinRows()).toMatchObject([{ code: "panel" }]);
  });

  it("starts nothing in a server without a plan, and finishes what was counted", async () => {
    begin({}, { has_plan: false });
    mayManage(true);
    rowsOf("discord_invite_joins").push({ guild_id: guildId, discord_user_id: OTHER_ID, code: "bio", joined_at: "2027-01-01T00:00:00.000Z", left_at: null });
    joins();
    gateway("INVITE_CREATE", { guild_id: guildId, channel_id: idsIn(guildId).general, code: "new", created_at: joinedAt(), max_age: 0, max_uses: 0, temporary: false, uses: 0 });
    leaves(OTHER_ID);
    await done();
    expect(asked).toEqual([]);
    expect(joinRows()).toEqual([{ code: "bio", who: null, left: true }]);
    expect(rowsOf("discord_invite_links")).toEqual([]);
  });

  it("writes nothing while the database can't say whose server it is, and looks for the leaves later", async () => {
    begin();
    mayManage(true);
    const guild = client.guilds.cache.get(guildId)!;
    countMissedLeaves(guild);
    await done();
    dropServerAccess(guildId);
    forgetTraces();
    outage.of = (name) => name === "discord_servers";
    leaves(OTHER_ID);
    await done();
    expect(writes).toEqual([]);
    // Not remembered as complete any more, so there is nothing left to take back.
    expect(expectMissedLeaves(guild)).toBe(false);
  });

  describe("who left while the bot was away", () => {
    /** Two people came in through a link, and only one of them is still in the server. */
    function twoCameIn() {
      begin({ invites_enabled: false });
      servers.get(guildId)!.members.delete(NEWCOMER_ID);
      for (const id of [NEWCOMER_ID, OTHER_ID]) {
        rowsOf("discord_invite_joins").push({ id, guild_id: guildId, discord_user_id: id, code: "bio", joined_at: "2027-01-01T00:00:00.000Z", left_at: null });
      }
      functions.discord_invite_stats = () => [{ code: "bio", source: "discord", joined: 2, still_here: 2, in_crowds: 0 }];
      return client.guilds.cache.get(guildId)!;
    }

    it("is counted once after every gap, also with the tracker off", async () => {
      const guild = twoCameIn();
      await invitesFeature.update!(guild);
      await done();
      expect(joinRows()).toEqual([
        { code: "bio", who: null, left: true },
        { code: "bio", who: OTHER_ID, left: false },
      ]);
      await invitesFeature.update!(guild);
      await done();
      // Somebody else who needs the list gets the same one.
      expect((await readMemberList(guild)).memberIds).not.toContain(NEWCOMER_ID);
      expect(memberLists).toBe(1);
      expectMissedLeaves(guild);
      await invitesFeature.update!(guild);
      await done();
      expect(memberLists).toBe(2);
    });

    it("is also asked for when everybody came in with a crowd", async () => {
      const guild = twoCameIn();
      functions.discord_invite_stats = () => [{ code: "bio", source: "discord", joined: 2, still_here: 0, in_crowds: 2 }];
      countMissedLeaves(guild);
      await done();
      expect(memberLists).toBe(1);
      expect(joinRows().map((row) => row.left)).toEqual([true, false]);
    });

    it("is tried again when the member list didn't come, and nobody counts as gone until then", async () => {
      const guild = twoCameIn();
      noMemberList = Response.json({ message: "internal error", code: 0 }, { status: 400 });
      countMissedLeaves(guild);
      await done();
      expect(joinRows().map((row) => row.left)).toEqual([false, false]);
      expect(reported).toHaveLength(1);
      noMemberList = null;
      countMissedLeaves(guild);
      await done();
      expect(joinRows().map((row) => row.left)).toEqual([true, false]);
    });

    it("also takes the numbers per member away, without any invite link", async () => {
      begin({ invites_enabled: false, analytics_enabled: true, analytics_members_enabled: true });
      servers.get(guildId)!.members.delete(NEWCOMER_ID);
      functions.discord_invite_stats = () => [];
      const kept: unknown[] = [];
      functions.forget_departed_discord_members = (args) => {
        kept.push(args);
        return null;
      };
      countMissedLeaves(client.guilds.cache.get(guildId)!);
      await done();
      expect(kept).toEqual([{ p_guild_id: guildId, p_member_ids: expect.arrayContaining([OTHER_ID]) }]);
      expect(JSON.stringify(kept)).not.toContain(NEWCOMER_ID);
    });

    it("isn't asked for when nobody is counted as still here", async () => {
      const guild = twoCameIn();
      functions.discord_invite_stats = () => [{ code: "bio", source: "discord", joined: 2, still_here: 0, in_crowds: 0 }];
      countMissedLeaves(guild);
      await done();
      expect(memberLists).toBe(0);
    });
  });

  it("does nothing in StreamWizard's own server or a server that is nobody's", async () => {
    begin();
    for (const id of [OWN_SERVER, `${guildId.slice(0, -2)}99`]) {
      inServer(id);
      servers.get(id)!.members.set(NEWCOMER_ID, []);
      forgetTraces();
      gateway("GUILD_MEMBER_ADD", memberPayload(id, NEWCOMER_ID));
      await done();
      expect(inviteTracker.follows(id)).toBe(false);
    }
    expect(joinRows()).toEqual([]);
    expect(rowsOf("discord_invite_links")).toEqual([]);
  });
});
