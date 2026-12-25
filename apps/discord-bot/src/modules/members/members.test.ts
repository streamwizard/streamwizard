import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Guild } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, writes, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// Which linked viewers the database has in a streamer's server, and what
// happens to the roles they were given, while people come, go and link.

const client = await bot.startBot();
const { membersFeature, twitchRolesFeature } = await import("./feature");
const { dropMemberList } = await import("./member-list");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");

const { gateway, MEMBER_ID, NEWCOMER_ID, OTHER_ID, OWNER_ID } = bot;
const GONE = "70000000000000009";
let nextServer = 100;
let server: string;

const linkViewer = (id: string) => rowsOf("discord_viewer_links").push({ discord_user_id: id, twitch_user_id: `twitch-${id}` });
const wasHere = (id: string, guildId = server) =>
  rowsOf("discord_server_viewers").push({ guild_id: guildId, discord_user_id: id, created_at: "2026-01-01T00:00:00.000Z" });
const viewers = (guildId = server) => rowsOf("discord_server_viewers").filter((row) => row.guild_id === guildId).map((row) => row.discord_user_id);
const grant = (id: string, patch: Row) => {
  const row = { guild_id: server, discord_user_id: id, source: "reward", changed_at: "2026-01-01T00:00:00.000Z", expires_at: null, give_before: null, ...patch };
  rowsOf("discord_role_grants").push(row);
  return row as Row;
};
const guildOf = (id = server): Guild => client.guilds.cache.get(id)!;

/** The bot is in a streamer's server. */
function add(row: Row = {}, switches: Row = {}): string {
  const id = `90000000000000${nextServer++}`;
  linkServer(id, row, switches);
  bot.inServer(id);
  dropServerCaches(id);
  return id;
}
function joins(id: string): void {
  bot.servers.get(server)!.members.set(id, []);
  gateway("GUILD_MEMBER_ADD", bot.memberPayload(server, id));
}
function leaves(id: string): void {
  bot.servers.get(server)!.members.delete(id);
  gateway("GUILD_MEMBER_REMOVE", { guild_id: server, user: { id, username: "gone", discriminator: "0" } });
}
/** What runs after a save, when the bot starts and every hour. */
async function update(id = server): Promise<void> {
  await membersFeature.update!(guildOf(id));
  await bot.settle();
}

/** How often Discord was asked for a part of the list. */
let pages: string[];
/** Runs when Discord is asked for the part after this id, before it answers. */
let onPage: Record<string, () => Response | void>;

beforeEach(() => {
  setSystemTime();
  bot.resetBot();
  pages = [];
  onPage = {};
  server = add();
  bot.discordAnswers.with = (_method, path) => {
    const after = /^\/guilds\/\d+\/members\?.*after=(\d+)/.exec(path)?.[1];
    if (!after) return null;
    pages.push(after);
    return onPage[after]?.() ?? null;
  };
});

const noAnswer = () => Response.json({ message: "internal error", code: 0 }, { status: 400 });
/** The last part of the list of a server with four members, which is empty. */
const LAST = "80000000000000000";

describe("people come and go", () => {
  test("a linked viewer who joins is in the server, until they leave", async () => {
    linkViewer(NEWCOMER_ID);
    joins(NEWCOMER_ID);
    await bot.settle();
    expect(viewers()).toEqual([NEWCOMER_ID]);
    leaves(NEWCOMER_ID);
    await bot.settle();
    expect(viewers()).toEqual([]);
    expect(bot.reported).toEqual([]);
  });

  test("a role that waited for somebody goes on when they are back, also without a link", async () => {
    const waiting = grant(NEWCOMER_ID, { state: "waiting" });
    joins(NEWCOMER_ID);
    await bot.settle();
    expect(waiting.state).toBe("give");
    expect(viewers()).toEqual([]);
  });

  test("somebody who leaves is out of the server before their roles are let go", async () => {
    wasHere(OTHER_ID);
    const active = grant(OTHER_ID, { state: "active" });
    const fromTwitch = grant(OTHER_ID, { state: "active", source: "twitch" });
    leaves(OTHER_ID);
    await bot.settle();
    expect([active.state, fromTwitch.state]).toEqual(["waiting", "done"]);
    expect(writes.indexOf("delete discord_server_viewers")).toBeLessThan(writes.indexOf("update discord_role_grants"));
  });

  test("whoever leaves and is right back is in the server", async () => {
    linkViewer(OTHER_ID);
    wasHere(OTHER_ID);
    leaves(OTHER_ID);
    joins(OTHER_ID);
    await bot.settle();
    expect(viewers()).toEqual([OTHER_ID]);
  });

  test.each([
    ["a leave that couldn't be saved", "discord_server_viewers"],
    ["a leave while nobody knows whose server it is", "discord_servers"],
  ])("%s is found with the next update", async (_what, table) => {
    linkViewer(OTHER_ID);
    await update();
    expect(viewers()).toEqual([OTHER_ID]);
    dropServerCaches(server);
    outage.of = (name) => name === table;
    leaves(OTHER_ID);
    await bot.settle();
    expect(bot.reported).toHaveLength(1);
    outage.of = null;
    setSystemTime(Date.now() + 1000);
    await update();
    expect(viewers()).toEqual([]);
  });
});

describe("comparing with the whole member list", () => {
  test("adds who is there, takes out who left, and lets their roles go", async () => {
    linkViewer(MEMBER_ID);
    linkViewer(GONE);
    wasHere(GONE);
    const active = grant(GONE, { state: "active" });
    const waiting = grant(OTHER_ID, { state: "waiting" });
    await update();
    expect(viewers()).toEqual([MEMBER_ID]);
    expect([active.state, waiting.state]).toEqual(["waiting", "give"]);
    expect(bot.reported).toEqual([]);
  });

  test("a big server is read in parts, and its members aren't kept in memory", async () => {
    const { members } = bot.servers.get(server)!;
    const last = "71000000000002499";
    for (let i = 0; i < 2500; i++) members.set(String(71000000000000000n + BigInt(i)), []);
    linkViewer(last);
    await update();
    expect(viewers()).toEqual([last]);
    expect(pages).toHaveLength(4);
    // However many members there are, the database is asked for them at once.
    expect(reads.filter((name) => name.includes("viewer") || name === "linked_discord_users")).toEqual(["discord_server_viewers", "linked_discord_users"]);
    expect(guildOf().members.cache.size).toBeLessThan(10);
  });

  test.each<[string, Record<string, () => Response>]>([
    ["a part of it doesn't come", { [LAST]: noAnswer }],
    ["it is empty", { 0: () => Response.json([]) }],
    ["the bot isn't on it", { 0: () => Response.json([{ user: { id: OWNER_ID } }]), [OWNER_ID]: () => Response.json([]) }],
  ])("nobody is taken for gone when %s, and it is tried again", async (_what, answers) => {
    linkViewer(MEMBER_ID);
    wasHere(OTHER_ID);
    onPage = answers;
    await update();
    expect(viewers()).toEqual([OTHER_ID]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot members: compare"]);
    onPage = {};
    linkViewer(OTHER_ID);
    await update();
    expect(viewers().sort()).toEqual([MEMBER_ID, OTHER_ID]);
  });

  test("a list that is much too short isn't used", async () => {
    gateway("GUILD_DELETE", { id: server, unavailable: true });
    gateway("GUILD_CREATE", { ...bot.serverPayload(server), member_count: 200 });
    wasHere(GONE);
    await update();
    expect(viewers()).toEqual([GONE]);
    expect(String(bot.reported[0]?.error)).toContain("4 of 200");
  });

  test("who leaves while the list is read isn't added again", async () => {
    linkViewer(OTHER_ID);
    wasHere(OTHER_ID);
    onPage[LAST] = () => leaves(OTHER_ID);
    await update();
    expect(viewers()).toEqual([]);
  });

  test("who joins while the list is read isn't taken for gone", async () => {
    linkViewer(NEWCOMER_ID);
    // They have a low id, so their part of the list was read before they came.
    onPage[LAST] = () => joins(NEWCOMER_ID);
    await update();
    expect(viewers()).toEqual([NEWCOMER_ID]);
  });

  test("a list from before a gap isn't used, and the next update reads a new one", async () => {
    linkViewer(MEMBER_ID);
    onPage[LAST] = () => {
      gateway("GUILD_DELETE", { id: server, unavailable: true });
      gateway("GUILD_CREATE", bot.serverPayload(server));
    };
    await update();
    expect(viewers()).toEqual([]);
    onPage = {};
    await update();
    expect(viewers()).toEqual([MEMBER_ID]);
  });

  test("happens once, until something may have been missed", async () => {
    await update();
    await update();
    expect(pages).toHaveLength(2);
    gateway("GUILD_CREATE", bot.serverPayload(server));
    await update();
    expect(pages).toHaveLength(2);
    gateway("GUILD_DELETE", { id: server, unavailable: true });
    gateway("GUILD_CREATE", bot.serverPayload(server));
    await update();
    expect(pages).toHaveLength(4);
  });

  test("again when Twitch roles are switched on, but not right after the last time", async () => {
    await update();
    await twitchRolesFeature.start!(guildOf());
    await bot.settle();
    expect(pages).toHaveLength(2);
    setSystemTime(Date.now() + 11 * 60_000);
    // The list itself is only shared for half a minute.
    dropMemberList(guildOf());
    await twitchRolesFeature.start!(guildOf());
    await bot.settle();
    expect(pages).toHaveLength(4);
  });

  test("a server without a plan keeps track too, so its roles can be taken back", async () => {
    server = add({ has_plan: false });
    linkViewer(MEMBER_ID);
    await update();
    expect(viewers()).toEqual([MEMBER_ID]);
  });

  test("when a plan is back, who linked in the meantime is added", async () => {
    server = add({ has_plan: false }, { twitch_roles_enabled: false });
    await syncServer(guildOf());
    await bot.settle();
    linkViewer(MEMBER_ID);
    await membersFeature.viewerLinked!(MEMBER_ID);
    expect(viewers()).toEqual([]);

    rowsOf("discord_servers").find((row) => row.guild_id === server)!.has_plan = true;
    dropServerCaches(server);
    setSystemTime(Date.now() + 11 * 60_000);
    await syncServer(guildOf());
    await bot.settle();
    expect(viewers()).toEqual([MEMBER_ID]);
  });
});

describe("somebody links their Twitch account", () => {
  const asked = (id: string) => `/guilds/${id}/members/${NEWCOMER_ID}`;
  /** Servers where the bot doesn't know the newcomer from memory. */
  const has = (id: string) => bot.servers.get(id)!.members.set(NEWCOMER_ID, []);

  test("they are added to every active server they are in already", async () => {
    const [second, elsewhere, ended] = [add(), add(), add({ has_plan: false })];
    for (const id of [server, second, ended]) has(id);
    linkViewer(NEWCOMER_ID);
    await membersFeature.viewerLinked!(NEWCOMER_ID);
    expect([server, second, elsewhere, ended].map((id) => viewers(id))).toEqual([[NEWCOMER_ID], [NEWCOMER_ID], [], []]);
    expect(bot.reported).toEqual([]);
  });

  test("somebody who leaves right after isn't in the server", async () => {
    await update();
    has(server);
    linkViewer(NEWCOMER_ID);
    const member = bot.memberPayload(server, NEWCOMER_ID);
    bot.discordAnswers.with = (_method, path) => {
      if (path !== asked(server)) return null;
      leaves(NEWCOMER_ID);
      return Response.json(member);
    };
    await membersFeature.viewerLinked!(NEWCOMER_ID);
    await bot.settle();
    expect(viewers()).toEqual([]);
  });

  test("a server that doesn't answer doesn't hold up the others, and is compared later", async () => {
    await update();
    const second = add();
    for (const id of [server, second]) has(id);
    linkViewer(NEWCOMER_ID);
    bot.discordAnswers.with = (_method, path) => (path === asked(server) ? noAnswer() : null);
    await expect(membersFeature.viewerLinked!(NEWCOMER_ID)).rejects.toThrow("1 servers");
    expect([viewers(), viewers(second)]).toEqual([[], [NEWCOMER_ID]]);
    bot.discordAnswers.with = null;
    await update();
    expect(viewers()).toEqual([NEWCOMER_ID]);
  });

  test("when the servers can't be read, every one is compared later", async () => {
    await update();
    has(server);
    linkViewer(NEWCOMER_ID);
    outage.of = (name) => name === "active_discord_servers";
    await expect(membersFeature.viewerLinked!(NEWCOMER_ID)).rejects.toThrow();
    outage.of = null;
    await update();
    expect(viewers()).toEqual([NEWCOMER_ID]);
  });
});
