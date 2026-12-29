import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { GuildMemberRoleManager, Status, type Guild } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, events, factsOf, fromDiscord, giveUp, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { default: available } = await import("@/events/workflows/guildAvailable");
const { changeRole } = await import("@/modules/roles/change-role");
const { dropServerAccess } = await import("@/modules/servers/access");
const { leaveServer } = await import("@/modules/servers/lifecycle/leave-server");
const { syncServer } = await import("@/modules/servers/sync-server");
const { startWorkflows } = await import("./jobs");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const GAINED = "discord.role_gained";
const LOST = "discord.role_lost";
const { MEMBER_ID, NEWCOMER_ID, OTHER_ID } = bot;
let server: string;
let role: string;
const guild = (): Guild => client.guilds.cache.get(server)!;

beforeEach(async () => {
  bot.resetBot();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
  role = bot.idsIn(server).memberRole;
});
afterEach(() => setSystemTime());

/** Changes somebody's roles in Discord, and tells the bot. */
async function roles(id: string, roleIds: string[], patch: Row = {}): Promise<void> {
  bot.servers.get(server)!.members.set(id, roleIds);
  await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, id, patch));
  await bot.settle();
}
const started = () => events().map((event) => ("member" in event.data ? `${event.type} ${event.data.member?.id}` : event.type));
/** The bot was just started: discord.js knows nobody but itself. */
const justStarted = () => guild().members.cache.clear();

describe("somebody gets or loses a role", () => {
  test("somebody the bot didn't come across since it started", async () => {
    setSystemTime(new Date("2027-03-01T18:00:30.000Z"));
    bot.servers.get(server)!.members.set(MEMBER_ID, [role]);
    addWorkflow(server, GAINED, { roleId: role });
    addWorkflow(server, LOST, { roleId: role });
    justStarted();
    await save(server);
    await roles(OTHER_ID, [role]);
    await roles(MEMBER_ID, [], { nick: "Koala" });
    const minute = Math.floor(Date.parse("2027-03-01T18:00:30.000Z") / 60_000);
    const userId = accountOf(server);
    const event = (type: string, change: string, id: string, name: string) => ({
      type,
      provider: "discord",
      id: `role-${change}-${server}-${id}-${role}-${minute}`,
      broadcasterId: channelOf(userId),
      occurredAt: "2027-03-01T18:00:30.000Z",
      data: { server: { id: server, name: `Server ${server.slice(-1)}` }, member: { id, name, ...factsOf(id), roles: change === "gained" ? [{ id: role, name: "role-12" }] : [] }, role: { id: role, name: "role-12" } },
    });
    expect(events()).toEqual([event(GAINED, "gained", OTHER_ID, "user-3"), event(LOST, "lost", MEMBER_ID, "Koala")] as never);
    expect(queued[0]?.job.userId).toBe(userId);
    expect(bot.reported).toEqual([]);
  });

  test("somebody who had it for long and gets a nickname starts nothing", async () => {
    bot.servers.get(server)!.members.set(MEMBER_ID, [role]);
    addWorkflow(server, GAINED, { roleId: role });
    justStarted();
    await save(server);
    await roles(MEMBER_ID, [role], { nick: "New" });
    expect(started()).toEqual([]);
  });

  test("only the role and the direction the workflow is about", async () => {
    addWorkflow(server, GAINED, { roleId: role });
    await save(server);
    await roles(MEMBER_ID, [bot.idsIn(server).managerRole]);
    await roles(MEMBER_ID, [role]);
    await roles(MEMBER_ID, []);
    expect(started()).toEqual([`${GAINED} ${MEMBER_ID}`]);
  });

  test("not for a bot, for who leaves, or for who comes in with it", async () => {
    addWorkflow(server, GAINED, { roleId: role });
    addWorkflow(server, LOST, { roleId: role });
    await save(server);
    await roles(person(1), [role], { user: { id: person(1), username: "helper", discriminator: "0", bot: true } });
    bot.servers.get(server)!.members.set(NEWCOMER_ID, [role]);
    await fromDiscord("GUILD_MEMBER_ADD", bot.memberPayload(server, NEWCOMER_ID));
    await roles(NEWCOMER_ID, [role], { nick: "New" });
    await fromDiscord("GUILD_MEMBER_REMOVE", { guild_id: server, user: { id: NEWCOMER_ID, username: "gone", discriminator: "0" } });
    await bot.settle();
    expect(started()).toEqual([]);
  });

  test("a role that was deleted wasn't taken off anybody", async () => {
    bot.servers.get(server)!.members.set(MEMBER_ID, [role]);
    addWorkflow(server, LOST, { roleId: role });
    await save(server);
    bot.gateway("GUILD_ROLE_DELETE", { guild_id: server, role_id: role });
    await roles(MEMBER_ID, []);
    expect(started()).toEqual([]);
    expect(bot.reported).toEqual([]);
  });

  test("a server without such a workflow isn't looked at, and neither is one whose plan ended", async () => {
    await save(server);
    bot.forgetTraces();
    let asked = 0;
    bot.discordAnswers.with = (_method, path) => (path.includes("/members?") ? (asked++, null) : null);
    await roles(MEMBER_ID, [role]);
    expect(asked).toBe(0);
    expect(reads).not.toContain("discord_role_marks");

    addWorkflow(server, GAINED, { roleId: role });
    await save(server);
    expect(asked).toBeGreaterThan(0);
    Object.assign(rowsOf("discord_servers")[0]!, { has_plan: false });
    dropServerAccess(server);
    await syncServer(guild());
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([]);
  });

  test("a crowd: the queue gets a part of it", async () => {
    for (let i = 0; i < 500; i++) bot.servers.get(server)!.members.set(person(i), []);
    addWorkflow(server, GAINED, { roleId: role });
    await save(server);
    for (let i = 0; i < 500; i++) {
      bot.servers.get(server)!.members.set(person(i), [role]);
      await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, person(i)));
    }
    await bot.settle();
    expect(queued).toHaveLength(300);
  });

  test("a crowd while Redis hangs: what it can't take is dropped and reported, not kept", async () => {
    const servers = [server, addServer(), addServer()];
    for (const id of servers) addWorkflow(id, GAINED, { roleId: bot.idsIn(id).memberRole });
    for (const id of servers) await save(id);
    redis.is = "stuck";
    for (const id of servers) {
      for (let i = 0; i < 200; i++) await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(id, person(i), { roles: [bot.idsIn(id).memberRole] }));
    }
    await bot.settle();
    giveUp();
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot workflows: queue"]);
  });
});

describe("what isn't known starts nothing", () => {
  test("a list that can't be read: nothing starts, and it is read again later", async () => {
    addWorkflow(server, GAINED, { roleId: role });
    let isAway = true;
    bot.discordAnswers.with = (_method, path) => (isAway && path.includes("/members?") ? Response.json({ code: 0, message: "broken" }, { status: 400 }) : null);
    await save(server);
    await roles(MEMBER_ID, [role]);
    expect(started()).toEqual([]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot workflows: member list"]);

    isAway = false;
    await save(server);
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([]);
    setSystemTime(new Date(Date.now() + 11 * 60_000));
    await save(server);
    await roles(OTHER_ID, []);
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([`${GAINED} ${OTHER_ID}`]);
  });

  test("a list that is too short isn't used", async () => {
    addWorkflow(server, GAINED, { roleId: role });
    guild().memberCount = 1000;
    await save(server);
    await roles(MEMBER_ID, [role]);
    expect(started()).toEqual([]);
  });

  test("a role somebody got while Discord was out of reach isn't new afterwards", async () => {
    addWorkflow(server, GAINED, { roleId: role });
    await save(server);
    bot.servers.get(server)!.members.set(MEMBER_ID, [role]);
    available.execute(guild());
    await roles(MEMBER_ID, [role], { nick: "New" });
    expect(started()).toEqual([]);
    await save(server);
    await roles(MEMBER_ID, [role], { nick: "Newer" });
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([`${GAINED} ${OTHER_ID}`]);
  });
});

describe("what we changed ourselves", () => {
  /** What the workflow engine, rest-api and the bot do before they change a role. */
  const mark = (id: string, minutesAgo = 0) =>
    rowsOf("discord_role_marks").push({ guild_id: server, discord_user_id: id, role_id: role, changed_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });

  beforeEach(async () => {
    addWorkflow(server, GAINED, { roleId: role });
    addWorkflow(server, LOST, { roleId: role });
    await save(server);
  });

  test("starts nothing, in both directions", async () => {
    mark(MEMBER_ID);
    await roles(MEMBER_ID, [role]);
    await roles(MEMBER_ID, []);
    expect(started()).toEqual([]);
    // Somebody else's doing.
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([`${GAINED} ${OTHER_ID}`]);
  });

  test("a mark counts for five minutes", async () => {
    mark(MEMBER_ID, 4);
    mark(OTHER_ID, 6);
    await roles(MEMBER_ID, [role]);
    await roles(OTHER_ID, [role]);
    expect(started()).toEqual([`${GAINED} ${OTHER_ID}`]);
  });

  test("a change that Discord tells late, after a break in the connection, is still ours", async () => {
    mark(MEMBER_ID, 20);
    const shard = client.ws.shards.get(0)!;
    shard.status = Status.Resuming;
    bot.servers.get(server)!.members.set(MEMBER_ID, [role]);
    await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, MEMBER_ID));
    shard.status = Status.Ready;
    await bot.settle();
    expect(started()).toEqual([]);
  });

  test("marks that can't be read start nothing, and that is reported", async () => {
    outage.of = (name) => name === "discord_role_marks";
    await roles(MEMBER_ID, [role]);
    expect(started()).toEqual([]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot workflows: role change"]);
  });

  test("what comes off when the bot is taken out of the server starts nothing", async () => {
    await roles(MEMBER_ID, [role]);
    queued.length = 0;
    rowsOf("discord_role_grants").push({ guild_id: server, discord_user_id: MEMBER_ID, role_id: role, already_had: false, state: "active" });
    bot.discordAnswers.with = (method, path) => {
      if (method === "DELETE" && path.endsWith(`/roles/${role}`)) void fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, MEMBER_ID, { roles: [] }));
      return null;
    };
    await leaveServer(server);
    await bot.settle();
    expect(bot.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([`DELETE /guilds/${server}/members/${MEMBER_ID}/roles/${role}`, `DELETE /users/@me/guilds/${server}`]);
    expect(started()).toEqual([]);
  });

  test("a mark that can't be written: the role isn't changed", async () => {
    outage.of = (name) => name === "discord_role_marks";
    const member = await guild().members.fetch(MEMBER_ID);
    await expect(changeRole(member, role, "give", { reason: "test", liveRoleId: null })).rejects.toThrow();
    expect(bot.sent).toEqual([]);
  });

  test("a crowd that presses for a role: nobody is marked long before Discord gets to them", async () => {
    // Discord takes them one by one.
    const waiting: (() => void)[] = [];
    const add = spyOn(GuildMemberRoleManager.prototype, "add").mockImplementation(async function (this: GuildMemberRoleManager) {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return this.member;
    });
    for (let i = 0; i < 40; i++) bot.servers.get(server)!.members.set(person(i), []);
    const members = await Promise.all(Array.from({ length: 40 }, (_, i) => guild().members.fetch(person(i))));
    const all = Promise.all(members.map((member) => changeRole(member, role, "give", { reason: "test", liveRoleId: null })));
    const marked = () => rowsOf("discord_role_marks").length;
    await bot.settle();
    expect(marked()).toBe(5);
    waiting.shift()!();
    await bot.settle();
    expect(marked()).toBe(6);
    while (waiting.length > 0) {
      waiting.shift()!();
      await bot.settle();
    }
    expect(new Set(await all)).toEqual(new Set(["done"]));
    expect(marked()).toBe(40);
    add.mockRestore();
  });
});
