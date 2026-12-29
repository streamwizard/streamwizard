import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import type { ServerAccess } from "@/server/discord/servers/access";

// What the builder's pickers get: only the streamer's own servers, each role
// with why it can't be given, and a Discord that is down never looks like a
// server without channels.

const GUILD = "900";
const OTHER_GUILD = "901";
const BOT = "50";
const ACTOR = "60";

const server = (id: string, name = `Server ${id}`) => ({ guild_id: id, name, user_id: "user-1", added_by_discord_user_id: ACTOR });
let active: ReturnType<typeof server>[] = [];
let access: Record<string, unknown> = {};
let serversDown = false;
let reads = 0;

const realServers = await import("@repo/supabase/queries/discord/servers/servers");
mock.module("@repo/supabase/queries/discord/servers/servers", () => ({
  ...realServers,
  listActiveServers: async () => {
    reads++;
    if (serversDown) throw new Error("database down");
    return active.map((row) => ({ server: row }));
  },
}));
const realReserved = await import("@repo/supabase/queries/discord/servers/reserved-roles");
mock.module("@repo/supabase/queries/discord/servers/reserved-roles", () => ({ ...realReserved, listReservedRoleIds: async () => ["13"] }));
mock.module("@/server/discord/servers/access", () => ({
  checkDiscordServer: async (_user: string, guildId: string) => (access[guildId] ?? { status: "active", server: server(guildId) }) as ServerAccess,
}));

const reported = spyOn(sentry, "reportError").mockImplementation(() => {});

const role = (id: string, name: string, position: number, permissions = "0") => ({ id, name, position, permissions, color: 0, managed: false, hoist: false, mentionable: false });
const MANAGE_ROLES = String(1 << 28);
let actorRoles: string[] | null = ["12"];
let down = new Set<string>();
/** The bot is an administrator, and "general" is only for the owner. */
let hidden = false;

function answer(path: string): Response {
  const [, , guildId] = path.split("/");
  if (path === "/users/@me") return Response.json({ id: BOT });
  if (guildId && down.has(guildId)) return new Response("busy", { status: 503 });
  if (path === `/guilds/${guildId}/channels`) {
    return Response.json([
      { id: "1", name: "Chat", type: 4, parent_id: null, position: 0 },
      { id: "2", name: "general", type: 0, parent_id: "1", position: 0, ...(hidden && { permission_overwrites: [{ id: guildId, type: 0, deny: "1024" }] }) },
      { id: "3", name: "news", type: 5, parent_id: null, position: 0 },
      { id: "4", name: "Lounge", type: 2, parent_id: "1", position: 1 },
      { id: "5", name: "ideas", type: 15, parent_id: "1", position: 2, flags: 1 << 4, available_tags: [{ id: "40", name: "Live", moderated: true, emoji_id: null, emoji_name: null }] },
      { id: "6", name: "help", type: 15, parent_id: null, position: 1 },
      { id: "7", name: "photos", type: 16, parent_id: null, position: 2, available_tags: [] },
    ]);
  }
  if (path === `/guilds/${guildId}/roles`) {
    return Response.json([
      role(guildId!, "@everyone", 0, "1024"),
      { ...role("10", "Regulars", 1), color: 0x9146ff },
      role("11", "StreamWizard", 5, hidden ? "8" : MANAGE_ROLES),
      role("12", "Admin", 6, MANAGE_ROLES),
      role("13", "Ticket staff", 2),
      role("14", "Mods", 3, String(1 << 13)),
      role("15", "Top", 7),
    ]);
  }
  if (path === `/guilds/${guildId}/members/${BOT}`) return Response.json({ user: { id: BOT }, roles: ["11"] });
  if (path === `/guilds/${guildId}/members/${ACTOR}`) {
    return actorRoles ? Response.json({ user: { id: ACTOR }, roles: actorRoles }) : Response.json({ code: 10007, message: "Unknown Member" }, { status: 404 });
  }
  if (path === `/guilds/${guildId}`) return Response.json({ id: guildId, name: "S", icon: null, owner_id: "1", system_channel_id: null, vanity_url_code: null });
  throw new Error(`Discord was asked for ${path}`);
}

process.env.DISCORD_BOT_TOKEN = "token";
const asked: string[] = [];
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
  const path = new URL(String(input)).pathname.replace("/api/v10", "");
  asked.push(path);
  return answer(path);
}) as typeof fetch);
afterAll(() => {
  fetchSpy.mockRestore();
  reported.mockRestore();
});

const { loadDiscordOptions } = await import("./discord-options");
const { forgetServerLists, lookAtServer } = await import("./discord-lists");

beforeEach(() => {
  active = [server(GUILD)];
  access = {};
  serversDown = false;
  reads = 0;
  actorRoles = ["12"];
  down = new Set();
  hidden = false;
  asked.length = 0;
  reported.mockClear();
  forgetServerLists();
});

test("without the bot's invite neither the database nor Discord is asked", async () => {
  const { servers, choices } = await loadDiscordOptions("user-1", ["cloud_obs"]);
  expect({ servers, choices: await choices, reads, asked }).toEqual({ servers: [], choices: [], reads: 0, asked: [] });
});

test("with an invite but no server yet Discord isn't asked", async () => {
  active = [];
  const { servers, choices } = await loadDiscordOptions("user-1", ["discord_bot"]);
  expect({ servers, choices: await choices, asked }).toEqual({ servers: [], choices: [], asked: [] });
});

test("the channels a message can go in come with their category, in Discord's order", async () => {
  const [choices] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  expect(choices?.channels).toEqual([
    { id: "3", name: "#news", category: "No category", isAnnouncement: true },
    { id: "2", name: "#general", category: "Chat", isAnnouncement: false },
  ]);
  expect(choices?.problem).toBeNull();
});

test("forums come on their own, with their tags, and a media channel isn't one", async () => {
  const [choices] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  expect(choices?.forums).toEqual([
    { id: "6", name: "help", category: null, tags: [], needsTag: false },
    { id: "5", name: "ideas", category: "Chat", tags: [{ id: "40", name: "Live", moderated: true }], needsTag: true },
  ]);
});

test("a role that may not be given says why, highest role first, and @everyone isn't listed", async () => {
  const [choices] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  const refused = Object.fromEntries((choices?.roles ?? []).map(({ name, notAllowed }) => [name, notAllowed]));
  expect(Object.keys(refused)).toEqual(["Top", "Admin", "StreamWizard", "Mods", "Ticket staff", "Regulars"]);
  expect(refused.Regulars).toBeNull();
  expect(refused.Top).toContain("above the bot's own role");
  expect(refused.Mods).toContain("can moderate");
  expect(refused["Ticket staff"]).toContain("staff role");
  expect(choices?.roles.at(-1)?.color).toBe("#9146ff");
});

test("a role that moderates may go to the channel's moderators, and to nobody else", async () => {
  const look = await lookAtServer("user-1", GUILD);
  if (look.status !== "ready") throw new Error(`The server is ${look.status}`);
  const { whyNotGive } = look.lists;
  expect(whyNotGive("14")).toBe("powerful");
  expect(whyNotGive("14", { forModerators: true })).toBeNull();
  // Managing roles is more than moderating, and staff roles stay ours.
  expect(whyNotGive("11", { forModerators: true })).toBe("powerful");
  expect(whyNotGive("13", { forModerators: true })).toBe("reserved");
});

test("nobody may give a role when the account that added the bot left the server", async () => {
  actorRoles = null;
  const [choices] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  expect(choices?.roles.find((r) => r.name === "Regulars")?.notAllowed).toContain("isn't in this server any more");
});

test("a server Discord doesn't answer for says so, and the other one still has its lists", async () => {
  active = [server(GUILD), server(OTHER_GUILD)];
  down.add(GUILD);
  const [first, second] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  expect(first?.problem).toContain("Discord didn't answer");
  expect(first?.channels).toEqual([]);
  expect(second?.problem).toBeNull();
  expect(second?.channels.length).toBe(2);
});

test("a server the streamer can't manage any more shows no channels or roles", async () => {
  access[GUILD] = { status: "stopped", why: "access_lost", server: server(GUILD) };
  const [choices] = await (await loadDiscordOptions("user-1", ["discord_bot"])).choices;
  expect(choices).toMatchObject({ channels: [], forums: [], voices: [], roles: [] });
  expect(choices?.problem).toContain("can't manage this server any more");
  expect(asked).toEqual([]);
});

test("servers that couldn't be read are not the same as no servers", async () => {
  serversDown = true;
  const { servers, choices } = await loadDiscordOptions("user-1", ["discord_bot"]);
  expect(servers).toBeNull();
  expect(await choices).toEqual([]);
  expect(reported).toHaveBeenCalledTimes(1);
});

test("an answer is used again for a minute, and asked again before a no", async () => {
  const count = () => asked.filter((path) => path.endsWith("/channels")).length;
  await lookAtServer("user-1", GUILD);
  await lookAtServer("user-1", GUILD, { again: true });
  expect(count()).toBe(1);
  const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
  await lookAtServer("user-1", GUILD);
  expect(count()).toBe(1);
  await lookAtServer("user-1", GUILD, { again: true });
  expect(count()).toBe(2);
  clock.mockRestore();
});

test("a private channel the account can't see itself stays out, also when the bot is an administrator", async () => {
  hidden = true;
  const names = async () => {
    const look = await lookAtServer("user-1", GUILD);
    return look.status === "ready" ? look.lists.channels.map(({ name }) => name) : [];
  };
  expect(await names()).toEqual(["Chat", "news", "Lounge", "ideas", "help", "photos"]);
  forgetServerLists();
  actorRoles = ["11"];
  expect(await names()).toContain("general");
});
