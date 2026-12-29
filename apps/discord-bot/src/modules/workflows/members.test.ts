import { beforeEach, describe, expect, test } from "bun:test";
import { GuildMemberFlags, Status } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, events, factsOf, fromDiscord, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { membersFeature } = await import("@/modules/members/feature");
const { startWorkflows } = await import("./jobs");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const JOINED = "discord.member_joined";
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
