import { ApplicationCommandType, ChannelType, InteractionType, OverwriteType, PermissionFlagsBits as Bit } from "discord.js";
import * as bot from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";
import { rowsOf, type Row } from "@/test/fake-database";
import { client } from "@/lib/discord-client";
import { dropServerCaches } from "@/modules/servers/sync-server";

// Only for tests: the part of Discord that voice channels need, on top of
// fake-bot.ts. Channels stay, somebody who is moved is told about, and what the
// bot has no permission for is refused, whatever the bot itself thinks it has.

type Json = Record<string, unknown>;
interface Rule {
  id: string;
  type: OverwriteType;
  allow: string;
  deny: string;
}
export interface FakeChannel {
  id: string;
  guild_id: string;
  type: ChannelType;
  name: string;
  parent_id: string | null;
  user_limit?: number;
  bitrate?: number;
  permission_overwrites: Rule[];
}

/** What the bot asks for when a streamer adds it, as far as voice needs it. */
export const BOT_MAY =
  Bit.ViewChannel | Bit.Connect | Bit.ManageChannels | Bit.MoveMembers | Bit.ManageRoles | Bit.SendMessages | Bit.EmbedLinks | Bit.ReadMessageHistory | Bit.PinMessages | Bit.CreateInstantInvite;

/** The channels the bot made and that are still there, by id. */
export const channels = new Map<string, FakeChannel>();
/** Who is in which voice channel. */
const places = new Map<string, string>();
/** Set to have Discord refuse something, asked before anything else. */
export const refuse: { with: ((method: string, path: string) => Response | null) | null } = { with: null };

const CATEGORY_MAX = 50;
let next = 0;

export const refusal = (status: number, code: number, errors?: Json): Response => Response.json({ code, message: "No", ...(errors && { errors }) }, { status });
export const slowDown = (seconds: number): Response =>
  Response.json(
    { message: "You are being rate limited.", retry_after: seconds, global: false },
    { status: 429, headers: { "retry-after": String(seconds), "x-ratelimit-scope": "user", "x-ratelimit-limit": "1", "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": String(seconds), "x-ratelimit-bucket": "make" } },
  );
const badParent = (code: string) => refusal(400, 50035, { parent_id: { _errors: [{ code, message: "No" }] } });

const botPermissions = (guildId: string): bigint => {
  const server = bot.servers.get(guildId)!;
  return [guildId, ...server.members.get(bot.BOT_ID)!].reduce((bits, id) => bits | (server.roles.get(id) ?? 0n), 0n);
};
const holds = (guildId: string, needed: bigint): boolean => {
  const bits = botPermissions(guildId);
  return (bits & Bit.Administrator) !== 0n || (bits & needed) === needed;
};

/** Discord takes only permissions the bot has itself, and Manage Roles only from an administrator. */
function mayPut(guildId: string, rules: Rule[]): boolean {
  const bits = rules.reduce((all, { allow, deny }) => all | BigInt(allow) | BigInt(deny), 0n);
  return holds(guildId, bits) && ((bits & Bit.ManageRoles) === 0n || holds(guildId, Bit.Administrator));
}
const rolesExist = (guildId: string, rules: Rule[]): boolean =>
  rules.every(({ id, type }) => type === OverwriteType.Member || bot.servers.get(guildId)!.roles.has(id));

const inCategory = (parentId: unknown): number => [...channels.values()].filter((channel) => channel.parent_id === parentId).length;
/** Lobby, talk, general and ticket. */
const IN_CATEGORY_FROM_THE_START = 4;

function make(guildId: string, body: Json): Response {
  const rules = (body.permission_overwrites as Rule[] | undefined) ?? [];
  if (!holds(guildId, Bit.ManageChannels) || !mayPut(guildId, rules)) return refusal(403, 50013);
  if (!rolesExist(guildId, rules)) return refusal(404, 10011);
  if (body.parent_id && body.parent_id !== bot.idsIn(guildId).category) return badParent("CHANNEL_PARENT_INVALID");
  if (body.parent_id && inCategory(body.parent_id) + IN_CATEGORY_FROM_THE_START >= CATEGORY_MAX) return badParent("CHANNEL_PARENT_MAX_CHANNELS");
  const channel = { id: `${guildId}7${100 + next++}`, guild_id: guildId, position: 9, parent_id: null, ...body, permission_overwrites: rules } as unknown as FakeChannel;
  channels.set(channel.id, channel);
  bot.gateway("CHANNEL_CREATE", { ...channel });
  return Response.json(channel);
}

/** Null: out of voice. */
function move(guildId: string, userId: string, to: string | null): Response {
  if (!holds(guildId, Bit.MoveMembers)) return refusal(403, 50013);
  if (!places.has(userId)) return refusal(400, 40032);
  if (to) places.set(userId, to);
  else places.delete(userId);
  bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(guildId, userId, to));
  return Response.json({ ...bot.memberPayload(guildId, userId) });
}

function answer(method: string, path: string): Response | null {
  const refused = refuse.with?.(method, path);
  if (refused) return refused;
  const body = (method === "GET" ? {} : (bot.sent.at(-1)?.body ?? {})) as Json;

  const [, guildId, what, target] = /^\/guilds\/(\d+)\/(\w+)(?:\/(\d+))?$/.exec(path) ?? [];
  if (guildId && method === "POST" && what === "channels") return make(guildId, body);
  if (guildId && target && method === "PATCH" && what === "members" && "channel_id" in body) return move(guildId, target, body.channel_id as string | null);

  if (method === "GET" && /\/messages\/pins(\?|$)/.test(path)) return Response.json({ items: [], has_more: false });
  const [, channelId, part] = /^\/channels\/(\d+)(\/invites)?$/.exec(path) ?? [];
  const channel = channelId && channels.get(channelId);
  if (!channel) return null;
  if (part) {
    return method === "POST"
      ? Response.json({ code: `code-${next++}`, channel_id: channel.id, channel, guild: { id: channel.guild_id, name: "Server" }, guild_id: channel.guild_id, inviter: { id: bot.BOT_ID, username: "bot", discriminator: "0" }, uses: 0, max_uses: body.max_uses, max_age: body.max_age, temporary: false, created_at: "2026-12-01T12:00:00.000Z", expires_at: "2026-12-01T13:00:00.000Z", type: 0 })
      : Response.json([]);
  }
  if (method === "GET") return Response.json(channel);
  if (method === "DELETE") {
    channels.delete(channel.id);
    bot.gateway("CHANNEL_DELETE", { ...channel });
    return Response.json(channel);
  }
  const rules = body.permission_overwrites as Rule[] | undefined;
  if (rules && !(holds(channel.guild_id, Bit.ManageRoles) && mayPut(channel.guild_id, rules))) return refusal(403, 50013);
  Object.assign(channel, body);
  bot.gateway("CHANNEL_UPDATE", { ...channel });
  return Response.json(channel);
}

/** Somebody goes to a voice channel, or out of voice with null. Done when the bot is. */
export async function goTo(guildId: string, userId: string, channelId: string | null): Promise<void> {
  if (channelId) places.set(userId, channelId);
  else places.delete(userId);
  bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(guildId, userId, channelId));
  await bot.settle();
}
export const placeOf = (userId: string): string | null => places.get(userId) ?? null;

let nextInteraction = 0;

/** Somebody uses a slash command in a voice channel's chat. `about` is who they picked as "member". Gives back what the bot answered. */
export async function useVoiceCommand(
  channelId: string,
  userId: string,
  name: string,
  { about, permissions = 0n, ...values }: { about?: string; permissions?: bigint; [option: string]: string | number | bigint | undefined } = {},
): Promise<string> {
  const guildId = channels.get(channelId)!.guild_id;
  const person = (id: string) => bot.memberPayload(guildId, id);
  const { user: picked, ...pickedMember } = about ? person(about) : {};
  const options = Object.entries(values).map(([option, value]) => ({ name: option, type: typeof value === "number" ? 4 : 3, value }));
  const from = bot.sent.length;
  bot.gateway("INTERACTION_CREATE", {
    id: `6300000000000000${10 + nextInteraction++}`,
    application_id: bot.BOT_ID,
    type: InteractionType.ApplicationCommand,
    data: {
      id: "1",
      name,
      type: ApplicationCommandType.ChatInput,
      options: about ? [{ name: "member", type: 6, value: about }, ...options] : options,
      ...(about && { resolved: { users: { [about]: picked }, members: { [about]: { ...pickedMember, permissions: "0" } } } }),
    },
    token: "interaction-token",
    version: 1,
    locale: "en-US",
    app_permissions: "0",
    entitlements: [],
    authorizing_integration_owners: {},
    attachment_size_limit: 1,
    channel_id: channelId,
    channel: { id: channelId, type: ChannelType.GuildVoice },
    guild_id: guildId,
    guild_locale: "en-US",
    member: { ...person(userId), permissions: String(permissions) },
  });
  await bot.settle();
  const said = bot.sent.slice(from).filter(({ path }) => path.startsWith("/interactions/") || path.startsWith("/webhooks/"));
  const last = said.at(-1)?.body as { content?: string; data?: { content?: string } } | undefined;
  return last?.content ?? last?.data?.content ?? "";
}

/** What the bot's role may do. `untold`: Discord knows, and the bot hasn't heard yet. */
export function botMay(guildId: string, permissions: bigint, { untold = false } = {}): void {
  const role = bot.idsIn(guildId).botRole;
  bot.servers.get(guildId)!.roles.set(role, permissions);
  if (!untold) bot.gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: bot.rolePayload(role, permissions) });
}

/** The category of the lobby, with these rules on it. */
export const categoryRules = (guildId: string, ...rules: { id: string; allow?: bigint; deny?: bigint }[]): void =>
  bot.gateway("CHANNEL_UPDATE", {
    id: bot.idsIn(guildId).category,
    guild_id: guildId,
    type: ChannelType.GuildCategory,
    name: "category",
    position: 0,
    parent_id: null,
    permission_overwrites: rules.map(({ id, allow = 0n, deny = 0n }) => ({ id, type: OverwriteType.Role, allow: String(allow), deny: String(deny) })),
  });

export const hubRow = (guildId: string, patch: Row = {}): Row => ({
  id: `hub-${guildId}`,
  guild_id: guildId,
  lobby_channel_id: bot.idsIn(guildId).lobby,
  category_id: null,
  name_template: "{username}'s channel",
  default_user_limit: 0,
  staff_role_ids: null,
  remember_owner_settings: false,
  created_at: "2026-01-01T00:00:00.000Z",
  ...patch,
});

/** A server with one lobby, in the state `patch` and `switches` say: see linkServer. Our own server isn't linked. */
export function setUpServer(guildId: string, { own = false, row, switches }: { own?: boolean; row?: Row; switches?: Row } = {}): void {
  bot.inServer(guildId);
  if (!own) linkServer(guildId, row, switches);
  rowsOf("discord_voice_hubs").push(hubRow(guildId));
  botMay(guildId, BOT_MAY);
  dropServerCaches(guildId);
}

/** What was sent to Discord, as "POST /guilds/1/channels". */
export const requests = (part = ""): string[] => bot.sent.map(({ method, path }) => `${method} ${path}`).filter((line) => line.includes(part));
export const problemsOf = (guildId: string): string[] =>
  rowsOf("discord_server_problems")
    .filter((row) => row.guild_id === guildId)
    .map(({ code }) => String(code));

/** Forgets everything between two tests. */
export function resetVoice(): void {
  bot.resetBot();
  channels.clear();
  places.clear();
  refuse.with = null;
  bot.discordAnswers.with = answer;
  // discord.js waits after 50 requests in a second, and the tests together make more.
  client.rest.globalRemaining = client.rest.options.globalRequestsPerSecond;
}
