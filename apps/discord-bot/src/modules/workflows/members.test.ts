import { beforeEach, describe, expect, test } from "bun:test";
import { GuildMemberFlags, Status } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, events, factsOf, fromDiscord, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { resetPresses } = await import("@/modules/role-buttons/press-limits");
const { membersFeature } = await import("@/modules/members/feature");
const { startWorkflows } = await import("./jobs");
const { linkDecided } = await import("@/modules/invites/member-link");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const JOINED = "discord.member_joined";
const LEFT = "discord.member_left";
const AGREED = "discord.rules_agreed";
const BOOSTED = "discord.server_boosted";
const LINKED = "discord.account_linked";
let server: string;

beforeEach(() => {
  bot.resetBot();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
});

async function joins(id: string, patch: Row = {}, guildId = server): Promise<void> {
  bot.servers.get(guildId)!.members.set(id, []);
  await fromDiscord("GUILD_MEMBER_ADD", bot.memberPayload(guildId, id, { joined_at: "2027-03-01T18:00:00.123Z", ...patch }));
}

describe("somebody joins", () => {
  test("starts the workflows of that server", async () => {
    addWorkflow(server, JOINED, { serverId: server });
    await save(server);
    await joins(bot.NEWCOMER_ID, { nick: "Newcomer" });
    await bot.settle();
    const userId = accountOf(server);
    const id = `joined-${server}-${bot.NEWCOMER_ID}-${Date.parse("2027-03-01T18:00:00.123Z")}`;
    expect(queued).toEqual([
      {
        jobId: `evt_discord_${id}`,
        job: {
          userId,
          chainDepth: 0,
          test: false,
          event: {
            type: JOINED,
            provider: "discord",
            id,
            broadcasterId: channelOf(userId),
            occurredAt: "2027-03-01T18:00:00.123Z",
            data: { server: { id: server, name: `Server ${server.slice(-1)}` }, member: { id: bot.NEWCOMER_ID, name: "Newcomer", ...factsOf(bot.NEWCOMER_ID), joinedAt: "2027-03-01T18:00:00.123Z" } },
          },
        },
      },
    ]);
  });

  describe("with a workflow that asks which invite link it was", () => {
    const asks = { live: { definition: { nodes: [{ id: "a", config: { message: "From {{ event.invite.name }}" } }] } } };
    const invites = () => events().map((event) => event.type === JOINED && event.data.invite);
    const isKnown = (code: string | null, joined_at: string) =>
      linkDecided(server, { discordUserId: bot.NEWCOMER_ID, joinedAt: new Date(joined_at), code, sameMoment: 1 });

    test("it starts as soon as that is known, with the streamer's own name for the link", async () => {
      addWorkflow(server, JOINED, { serverId: "" }, asks);
      rowsOf("discord_invite_links").push({ guild_id: server, code: "bio", name: "Instagram" });
      await save(server);
      const joined_at = new Date().toISOString();
      await joins(bot.NEWCOMER_ID, { joined_at });
      await bot.settle();
      expect(queued).toEqual([]);
      isKnown("bio", joined_at);
      await bot.settle();
      expect(invites()).toEqual([{ code: "bio", name: "Instagram" }]);
    });

    test("it starts without one when nobody knows, or when the database doesn't say", async () => {
      addWorkflow(server, JOINED, { serverId: "" }, asks);
      await save(server);
      const joined_at = new Date().toISOString();
      isKnown(null, joined_at);
      await joins(bot.NEWCOMER_ID, { joined_at });
      await bot.settle();
      expect(invites()).toEqual([undefined]);

      queued.length = 0;
      outage.of = (name) => name === "discord_invite_joins";
      await joins(bot.NEWCOMER_ID, { joined_at: "2026-03-01T18:00:00.000Z" });
      await bot.settle();
      expect(invites()).toEqual([undefined]);
    });

    test("without such a workflow, or with the invite tracker off, nobody waits for it", async () => {
      addWorkflow(server, JOINED, { serverId: server });
      const other = addServer({}, accountOf(server));
      rowsOf("discord_server_settings").find((row) => row.guild_id === other)!.invites_enabled = false;
      addWorkflow(other, JOINED, { serverId: other }, asks);
      await save(server);
      for (const guildId of [server, other]) await joins(bot.NEWCOMER_ID, { joined_at: new Date().toISOString() }, guildId);
      await bot.settle();
      expect(invites()).toEqual([undefined, undefined]);
      expect(reads).not.toContain("discord_invite_joins");
    });
  });

  test("also while the connection was gone for a moment, and only once", async () => {
    addWorkflow(server, JOINED, { serverId: "" });
    await save(server);
    const shard = client.ws.shards.get(0)!;
    shard.status = Status.Resuming;
    await joins(bot.NEWCOMER_ID);
    shard.status = Status.Ready;
    await joins(bot.NEWCOMER_ID);
    await bot.settle();
    expect(events()).toHaveLength(1);
  });

  test("not when it is a bot or a guest", async () => {
    addWorkflow(server, JOINED, { serverId: "" });
    await save(server);
    await joins(person(1), { user: { id: person(1), username: "helper", discriminator: "0", bot: true } });
    await joins(person(2), { flags: GuildMemberFlags.IsGuest });
    await joins(person(3), { joined_at: null });
    await bot.settle();
    expect(queued).toEqual([]);
  });

  test("not in our own server, nobody's, one without a plan, another server of the streamer or one of somebody else", async () => {
    const other = addServer({}, accountOf(server));
    const ended = addServer({ has_plan: false });
    const strangers = addServer();
    const nobodys = "90000000000000003";
    for (const id of [bot.OWN_SERVER, nobodys]) bot.inServer(id);
    addWorkflow(server, JOINED, { serverId: server });
    addWorkflow(ended, JOINED, { serverId: "" });
    await save(server);
    for (const id of [other, ended, strangers, nobodys, bot.OWN_SERVER]) await joins(bot.NEWCOMER_ID, {}, id);
    await bot.settle();
    expect(queued).toEqual([]);
    expect(bot.reported).toEqual([]);
  });

  test("a crowd of 500: the queue gets a part of it, and nobody's welcome waits for Redis", async () => {
    addWorkflow(server, JOINED, { serverId: "" });
    await save(server);
    for (let i = 0; i < 500; i++) await joins(person(i));
    await bot.settle();
    expect(queued).toHaveLength(300);
  });

  test("a database that doesn't say whose server it is starts nothing", async () => {
    addWorkflow(server, JOINED, { serverId: "" });
    await save(server);
    const { dropServerAccess } = await import("@/modules/servers/access");
    dropServerAccess(server);
    outage.of = (name) => name === "discord_servers";
    await joins(bot.NEWCOMER_ID);
    await bot.settle();
    expect(queued).toEqual([]);
  });
});

describe("somebody leaves", () => {
  const leaves = (id: string, patch: Row = {}) => fromDiscord("GUILD_MEMBER_REMOVE", { guild_id: server, user: { ...(bot.memberPayload(server, id).user as Row), ...patch } });

  beforeEach(async () => {
    addWorkflow(server, LEFT, { serverId: "" });
    await save(server);
  });

  test("starts the workflows of that server, with what the bot knew about them", async () => {
    await leaves(bot.OTHER_ID);
    await bot.settle();
    expect(events()).toMatchObject([
      { type: LEFT, id: expect.stringContaining(`left-${server}-${bot.OTHER_ID}-`), data: { server: { id: server }, member: { id: bot.OTHER_ID, name: "user-3", ...factsOf(bot.OTHER_ID), isBoosting: false } } },
    ]);
  });

  test("somebody the bot never came across has no roles in it, and not an empty list", async () => {
    client.guilds.cache.get(server)!.members.cache.delete(bot.OTHER_ID);
    await leaves(bot.OTHER_ID);
    await bot.settle();
    expect(events().map(({ data }) => "member" in data && data.member)).toEqual([{ id: bot.OTHER_ID, name: "user-3", accountCreatedAt: String(factsOf(bot.OTHER_ID).accountCreatedAt) }]);
  });

  test("not when it is a bot", async () => {
    await leaves(bot.OTHER_ID, { bot: true });
    await bot.settle();
    expect(queued).toEqual([]);
  });
});

describe("somebody boosts", () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const changes = (patch: Row, id = bot.OTHER_ID) => fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, id, patch));
  const forget = () => client.guilds.cache.get(server)!.members.cache.delete(bot.OTHER_ID);

  beforeEach(async () => {
    addWorkflow(server, BOOSTED, { serverId: "" });
    await save(server);
  });

  test("starts the workflows of that server once, whatever else changes about them", async () => {
    const since = minutesAgo(0);
    await changes({ premium_since: since });
    await changes({ premium_since: since, nick: "Booster" });
    // As after a restart: Discord sends them again and the bot doesn't know them.
    forget();
    await changes({ premium_since: since, nick: "Again" });
    await bot.settle();
    expect(events()).toMatchObject([{ type: BOOSTED, id: `boosted-${server}-${bot.OTHER_ID}-${Date.parse(since)}`, occurredAt: since, data: { member: { id: bot.OTHER_ID, isBoosting: true } } }]);
  });

  test("somebody who boosted already isn't new, also when the bot just started", async () => {
    forget();
    await changes({ premium_since: minutesAgo(60 * 24 * 90), nick: "Loyal" });
    await bot.settle();
    expect(queued).toEqual([]);
  });

  test("a boost from before the workflow was switched on isn't news to a bot that knew about it", async () => {
    const since = minutesAgo(5);
    client.guilds.cache.get(server)!.members.cache.get(bot.OTHER_ID)!.premiumSinceTimestamp = Date.parse(since);
    await changes({ premium_since: since, nick: "Booster" });
    await bot.settle();
    expect(queued).toEqual([]);
  });

  test("not when they stop, change something else, or are a bot", async () => {
    await changes({ premium_since: null });
    await changes({ nick: "Other" });
    await changes({ premium_since: minutesAgo(0), user: { id: bot.OTHER_ID, username: "helper", discriminator: "0", bot: true } });
    await bot.settle();
    expect(queued).toEqual([]);
  });
});

describe("somebody agrees to the rules", () => {
  async function press(): Promise<void> {
    // Without the member of the message, which would give the bot itself other roles.
    const { member: _member, ...message } = bot.messagePayload(server);
    bot.pressButton(server, "rules:agree", { message: { ...message, author: { ...(message.author as object), id: bot.BOT_ID, bot: true } } });
    await bot.settle();
    resetPresses();
  }
  async function acceptsOnScreen(id: string): Promise<void> {
    // The day fake-bot has everybody join, as in a press.
    const { joined_at } = bot.memberPayload(server, id);
    await joins(id, { joined_at, pending: true });
    await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, id, { pending: false }));
    await bot.settle();
  }

  beforeEach(async () => {
    resetPresses();
    addWorkflow(server, AGREED, { serverId: server });
    await save(server);
  });

  test("with the button under the rules, and a second press starts nothing", async () => {
    await press();
    await press();
    expect(events()).toMatchObject([{ type: AGREED, data: { server: { id: server }, member: { id: bot.MEMBER_ID } } }]);
  });

  test("on Discord's own screen, and not before that", async () => {
    await joins(bot.NEWCOMER_ID, { pending: true });
    await bot.settle();
    expect(queued).toEqual([]);
    await acceptsOnScreen(bot.NEWCOMER_ID);
    expect(events()).toMatchObject([
      { type: AGREED, id: `rules-${server}-${bot.NEWCOMER_ID}-${Date.parse("2026-01-01T00:00:00.000Z")}`, data: { member: { id: bot.NEWCOMER_ID } } },
    ]);
  });

  test("with both is one event", async () => {
    await acceptsOnScreen(bot.MEMBER_ID);
    await press();
    expect(events()).toHaveLength(1);
  });

  test("nothing starts in a server without such a workflow, or for another change to a member", async () => {
    await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, bot.OTHER_ID, { nick: "Other" }));
    server = addServer();
    await press();
    expect(queued).toEqual([]);
  });
});

describe("somebody links their accounts", () => {
  const link = (id: string) =>
    rowsOf("discord_viewer_links").push({ discord_user_id: id, twitch_user_id: "4242", twitch_login: "koala_live", twitch_display_name: "Koala_Live", linked_at: "2027-03-01T18:00:00.000Z" });

  test("starts the workflows of every server they are in, with both accounts", async () => {
    const second = addServer();
    // They are in this one too, but it has no such workflow.
    addServer();
    for (const id of [server, second]) addWorkflow(id, LINKED, { serverId: "" });
    await save(server);
    bot.servers.get(second)!.members.delete(bot.OTHER_ID);
    client.guilds.cache.get(second)!.members.cache.delete(bot.OTHER_ID);
    link(bot.OTHER_ID);
    await membersFeature.viewerLinked!(bot.OTHER_ID);
    await bot.settle();
    expect(events()).toEqual([
      {
        type: LINKED,
        provider: "discord",
        id: `linked-${server}-${bot.OTHER_ID}-4242-${Date.parse("2027-03-01T18:00:00.000Z")}`,
        broadcasterId: channelOf(accountOf(server)),
        occurredAt: "2027-03-01T18:00:00.000Z",
        data: { server: { id: server, name: `Server ${server.slice(-1)}` }, member: { id: bot.OTHER_ID, name: "user-3", ...factsOf(bot.OTHER_ID), isBoosting: false }, user: { id: "4242", login: "koala_live", name: "Koala_Live" } },
      },
    ]);
  });

  test("a server that can't be asked holds up none of the others", async () => {
    const broken = addServer();
    for (const id of [broken, server]) addWorkflow(id, LINKED, { serverId: "" });
    await save(server);
    client.guilds.cache.get(broken)!.members.cache.delete(bot.OTHER_ID);
    bot.discordAnswers.with = (_method, path) => (path.startsWith(`/guilds/${broken}/members/`) ? Response.json({ code: 0, message: "broken" }, { status: 400 }) : null);
    link(bot.OTHER_ID);
    await expect(membersFeature.viewerLinked!(bot.OTHER_ID)).rejects.toThrow("in 1 servers");
    await bot.settle();
    expect(events().map(({ data }) => "server" in data && data.server?.id)).toEqual([server]);
  });

  test("without such a workflow nothing more is looked up", async () => {
    link(bot.OTHER_ID);
    await save(server);
    bot.forgetTraces();
    await membersFeature.viewerLinked!(bot.OTHER_ID);
    await bot.settle();
    expect(reads.filter((name) => name === "discord_viewer_links")).toHaveLength(1);
    expect(queued).toEqual([]);
  });
});
