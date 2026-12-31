import { afterAll, beforeAll, beforeEach, expect, it, setSystemTime, spyOn } from "bun:test";
import { PermissionFlagsBits, Status, type APIGuildMember, type Client } from "discord.js";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { design, embed, letEmbed } from "@/test/fake-messages";
import { fillServer, linkServer } from "@/test/fill-server";

// The connection to Discord breaks and comes back, and Discord then sends what
// happened in between.

const SERVER = "10000000000000005";
const ids = bot.idsIn(SERVER);
let client: Client<true>;
let links: Record<string, number>;
let sleeping: ReturnType<typeof spyOn>;
let now = Date.parse("2027-03-01T18:00:00.000Z");
let sleeps = 0;

const { inviteTracker } = await import("@/modules/invites/live-tracker");
const { activity } = await import("@/modules/analytics/counter");
const { dropServerAccess } = await import("@/modules/servers/access");
const { invalidateTicketConfig } = await import("@/lib/tickets");
const { noteWhoWaits } = await import("./rules-screen");

/** Until nobody waits for anything any more. Waiting takes no time. */
async function done(): Promise<void> {
  for (let before = -1; before !== sleeps; ) {
    before = sleeps;
    await bot.settle();
  }
}

/** As @discordjs/ws gives it to discord.js: those who listen for the raw event come first. */
function send(type: string, data: Record<string, unknown>): void {
  (client.ws as unknown as { emit(type: string, data: unknown, shardId: number): boolean }).emit(type, data, 0);
  bot.gateway(type, data);
}
const joins = (guildId: string, id: string, patch: Record<string, unknown> = {}) => {
  bot.servers.get(guildId)!.members.set(id, []);
  send("GUILD_MEMBER_ADD", bot.memberPayload(guildId, id, { joined_at: new Date(++now).toISOString(), ...patch }));
};
const userOf = (id: string) => ({ id, username: `user-${id.slice(-1)}`, discriminator: "0", avatar: null });
const leaves = (guildId: string, id: string) => send("GUILD_MEMBER_REMOVE", { guild_id: guildId, user: userOf(id) });

/** What Discord sends once the connection is back. */
async function afterBreak(replay: () => void): Promise<void> {
  const shard = client.ws.shards.get(0)!;
  shard.status = Status.Resuming;
  replay();
  shard.status = Status.Ready;
  await done();
}
const joinRows = () => rowsOf("discord_invite_joins").map(({ discord_user_id, code, left_at }) => ({ who: discord_user_id, code, left: left_at != null }));
const roleGivenTo = () => bot.sent.filter(({ path }) => path.endsWith(`/roles/${ids.memberRole}`)).map(({ path }) => path.split("/")[4]);

beforeAll(async () => {
  client = await bot.startBot();
  const { default: event } = await import("@/events/replayedMembers");
  await event.execute(client);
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
beforeEach(async () => {
  await done();
  bot.resetBot();
  inviteTracker.forget(SERVER);
  dropServerAccess(SERVER);
  setSystemTime(now);
  links = { bio: 4, panel: 9 };
  bot.discordAnswers.with = (method, path) =>
    method === "GET" && path.endsWith("/invites")
      ? Response.json(Object.entries(links).map(([code, uses]) => ({ code, uses, max_uses: 0, max_age: 0, channel: { id: ids.general }, created_at: "2027-02-01T00:00:00.000Z", expires_at: null })))
      : null;
  bot.inServer(SERVER);
  linkServer(SERVER, {}, { welcome_enabled: false, voice_enabled: false, join_role_enabled: true, join_role_id: ids.memberRole });
  const rights = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles;
  bot.gateway("GUILD_ROLE_UPDATE", { guild_id: SERVER, role: bot.rolePayload(ids.botRole, rights) });
  await inviteTracker.refresh(SERVER);
  await done();
  bot.forgetTraces();
});

it("counts who came in during the break for their own link, and the next one for theirs", async () => {
  links.bio = 5;
  await afterBreak(() => joins(SERVER, bot.NEWCOMER_ID));
  links.panel = 10;
  joins(SERVER, bot.OTHER_ID);
  await done();
  expect(joinRows()).toEqual([
    { who: bot.NEWCOMER_ID, code: "bio", left: false },
    { who: bot.OTHER_ID, code: "panel", left: false },
  ]);
  expect(roleGivenTo()).toEqual([bot.NEWCOMER_ID, bot.OTHER_ID]);
  expect(bot.reported).toEqual([]);
});

it("counts who left during the break, also when they came in during it", async () => {
  links.bio = 5;
  joins(SERVER, bot.NEWCOMER_ID);
  await done();
  links.panel = 10;
  await afterBreak(() => {
    leaves(SERVER, bot.NEWCOMER_ID);
    joins(SERVER, bot.OTHER_ID);
    leaves(SERVER, bot.OTHER_ID);
  });
  expect(joinRows()).toEqual([
    { who: null, code: "bio", left: true },
    { who: null, code: "panel", left: true },
  ]);
});

it("gives the role to who got through the rules during the break", async () => {
  joins(SERVER, bot.NEWCOMER_ID, { pending: true });
  await done();
  expect(roleGivenTo()).toEqual([]);
  await afterBreak(() => send("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.NEWCOMER_ID, { pending: false })));
  expect(roleGivenTo()).toEqual([bot.NEWCOMER_ID]);
});

it("gives it too when the bot only knows from the member list that they waited", async () => {
  bot.servers.get(SERVER)!.members.set(bot.NEWCOMER_ID, []);
  noteWhoWaits(client.guilds.cache.get(SERVER)!, [{ ...bot.memberPayload(SERVER, bot.NEWCOMER_ID), pending: true } as unknown as APIGuildMember]);
  await afterBreak(() => {
    send("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.NEWCOMER_ID, { pending: false }));
    send("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.OTHER_ID, { pending: false, nick: "Other" }));
  });
  expect(roleGivenTo()).toEqual([bot.NEWCOMER_ID]);
});

it("counts who came and went during the break, and says goodbye", async () => {
  Object.assign(rowsOf("discord_server_settings")[0]!, {
    analytics_enabled: true,
    leave_enabled: true,
    leave_channel_id: ids.general,
    leave_message: design(embed("e1", "{name} left.")),
    leave_texts: [],
  });
  letEmbed(SERVER, true);
  dropServerAccess(SERVER);
  activity.forget(SERVER);
  // In a big server the bot doesn't know most of the members.
  client.guilds.cache.get(SERVER)!.members.cache.delete(bot.OTHER_ID);

  await afterBreak(() => {
    joins(SERVER, bot.NEWCOMER_ID);
    leaves(SERVER, bot.MEMBER_ID);
    leaves(SERVER, bot.OTHER_ID);
    // Somebody who was banned leaves too, but doesn't get a goodbye.
    leaves(SERVER, bot.OWNER_ID);
    send("GUILD_BAN_ADD", { guild_id: SERVER, user: userOf(bot.OWNER_ID) });
  });
  expect(activity.take(SERVER)).toMatchObject({ joins: 1, leaves: 3 });
  const goodbyes = bot.sent.filter(({ method, path }) => method === "POST" && path === `/channels/${ids.general}/messages`);
  expect(goodbyes.map(({ body }) => (body as { embeds: { description: string }[] }).embeds[0]?.description)).toEqual(["user-2 left.", "user-3 left."]);
  expect(bot.reported).toEqual([]);
});

it("tells everybody once with a whole connection", async () => {
  links.bio = 5;
  joins(SERVER, bot.NEWCOMER_ID);
  await done();
  expect(joinRows()).toEqual([{ who: bot.NEWCOMER_ID, code: "bio", left: false }]);
  expect(roleGivenTo()).toEqual([bot.NEWCOMER_ID]);
});

it("only erases what we counted in our own server, and does nothing in one that is nobody's", async () => {
  const nobodys = "10000000000000006";
  for (const id of [bot.OWN_SERVER, nobodys]) bot.inServer(id);
  bot.forgetTraces();
  await afterBreak(() => {
    for (const id of [bot.OWN_SERVER, nobodys]) {
      joins(id, bot.NEWCOMER_ID);
      leaves(id, bot.NEWCOMER_ID);
    }
  });
  expect(bot.trace(SERVER)).toEqual(["database call delete_discord_member_activity"]);
});

it("closes the ticket of who left during the break, where the server wants that", async () => {
  for (const id of [SERVER, bot.OWN_SERVER]) {
    if (id !== SERVER) bot.inServer(id);
    fillServer(id);
    invalidateTicketConfig(id);
  }
  rowsOf("discord_ticket_settings").find((row) => row.guild_id === SERVER)!.close_on_member_leave = false;
  const leave = () => afterBreak(() => [SERVER, bot.OWN_SERVER].forEach((id) => leaves(id, bot.MEMBER_ID)));
  const tickets = () => rowsOf("discord_tickets").map(({ status, close_code }) => [status, close_code]);
  await leave();
  expect(tickets()).toEqual([["open", undefined], ["closed", "member_left"]]);

  rowsOf("discord_ticket_settings").find((row) => row.guild_id === SERVER)!.close_on_member_leave = true;
  invalidateTicketConfig(SERVER);
  await leave();
  expect(tickets()).toEqual([["closed", "member_left"], ["closed", "member_left"]]);
  expect(bot.reported).toEqual([]);
});
