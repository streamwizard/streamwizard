import { mock } from "bun:test";
import {
  ApplicationCommandType,
  ChannelType,
  ComponentType,
  InteractionType,
  PermissionFlagsBits,
  Status,
  WebSocketShard,
  type Client,
} from "discord.js";
import { answerDatabase, reads, resetDatabase, writes } from "./fake-database";

// Only for tests: the real bot, with every event listener and the real
// discord.js client, cut off from the network. Discord's gateway is `gateway()`,
// its REST API answers from `servers`, and the database is fake-database.ts. So
// a test says what happened in Discord and reads back what the bot did with it.
//
// Import this before the code under test, and load that with `await import`.

export const OWN_SERVER = "90000000000000001";
const SUPABASE = "http://database.test";
const DISCORD = "https://discord.com/api/v10";
const BOT_TOKEN = "bot-token-for-tests";

Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: SUPABASE,
  SUPABASE_SECRET_KEY: "database-key-for-tests",
  DISCORD_BOT_TOKEN: BOT_TOKEN,
  DISCORD_CLIENT_ID: "80000000000000000",
  DISCORD_GUILD_ID: OWN_SERVER,
  NEXT_PUBLIC_BASE_URL: "https://streamwizard.test",
  NEXT_PUBLIC_CDN_URL: "https://cdn.streamwizard.test",
});

export const BOT_ID = "80000000000000000";
export const OWNER_ID = "70000000000000001";
export const MEMBER_ID = "70000000000000002";
export const OTHER_ID = "70000000000000003";
/** Somebody who isn't in the server yet. */
export const NEWCOMER_ID = "70000000000000004";

/** What was sent to Discord, in order. Reading isn't in here. */
export const sent: { method: string; path: string; body: unknown }[] = [];
export const tracked: { userId: string; event: string }[] = [];
export const reported: { error: unknown; area: string }[] = [];
/** Set to answer a request to Discord yourself. Null: the usual answer. */
export const discordAnswers: { with: ((method: string, path: string) => Response | null) | null } = { with: null };

mock.module("@repo/posthog/server", () => ({
  trackServer: (userId: string, event: string) => void tracked.push({ userId, event }),
  configureTracking: () => {},
  flushTracking: async () => {},
}));
mock.module("@repo/sentry", () => ({
  reportError: (error: unknown, area: string) => void reported.push({ error, area }),
  reportFatal: () => {},
  flushSentry: async () => {},
}));

type Json = Record<string, unknown>;

export interface FakeServer {
  id: string;
  name: string;
  icon: string | null;
  ownerId: string;
  /** Role id to its permissions. The everyone role has the server's id. */
  roles: Map<string, bigint>;
  /** Member id to the roles they have. */
  members: Map<string, string[]>;
}

/** The servers the bot is in, as Discord knows them. */
export const servers = new Map<string, FakeServer>();

/** The ids of what is in a server. */
export const idsIn = (guildId: string) => ({
  general: `${guildId}01`,
  lobby: `${guildId}02`,
  talk: `${guildId}03`,
  category: `${guildId}04`,
  /** The channel of an open ticket, in a server from fill-server.ts. */
  ticket: `${guildId}05`,
  botRole: `${guildId}11`,
  memberRole: `${guildId}12`,
  managerRole: `${guildId}13`,
});

const user = (id: string): Json => ({ id, username: `user-${id.slice(-1)}`, discriminator: "0", avatar: null, bot: id === BOT_ID });
const memberOf = (server: FakeServer, id: string): Json => ({
  user: user(id),
  roles: server.members.get(id) ?? [],
  joined_at: "2026-01-01T00:00:00.000Z",
  deaf: false,
  mute: false,
  flags: 0,
});
const roleOf = (id: string, permissions: bigint, position: number): Json => ({
  id,
  name: `role-${id.slice(-2)}`,
  permissions: String(permissions),
  position,
  color: 0,
  hoist: false,
  managed: false,
  mentionable: false,
  flags: 0,
});

function guildPayload(server: FakeServer): Json {
  const ids = idsIn(server.id);
  const channel = (id: string, type: ChannelType, extra: Json = {}): Json => ({ id, type, name: `channel-${id.slice(-2)}`, position: 0, permission_overwrites: [], parent_id: ids.category, ...extra });
  return {
    id: server.id,
    name: server.name,
    icon: server.icon,
    owner_id: server.ownerId,
    system_channel_id: ids.general,
    member_count: server.members.size,
    premium_tier: 0,
    features: [],
    emojis: [],
    stickers: [],
    voice_states: [],
    roles: [...server.roles].map(([id, permissions], position) => roleOf(id, permissions, position)),
    channels: [
      channel(ids.category, ChannelType.GuildCategory, { parent_id: null }),
      channel(ids.general, ChannelType.GuildText),
      channel(ids.lobby, ChannelType.GuildVoice, { bitrate: 64000, user_limit: 0 }),
      channel(ids.talk, ChannelType.GuildVoice, { bitrate: 64000, user_limit: 0 }),
      channel(ids.ticket, ChannelType.GuildText),
    ],
    members: [...server.members.keys()].map((id) => memberOf(server, id)),
  };
}

const refusal = (status: number, code: number, message: string) => Response.json({ code, message }, { status });
let nextChannel = 50;
/** The channels the bot made. */
const madeChannels = new Map<string, Json>();
let nextMessage = 0;

function answerDiscord(method: string, path: string, body: unknown): Response {
  const own = discordAnswers.with?.(method, path);
  if (own) return own;

  const [place = "", query] = path.split("?");
  if (method === "GET" && place === "/users/@me/guilds") {
    const after = new URLSearchParams(query).get("after") ?? "0";
    const limit = Number(new URLSearchParams(query).get("limit") ?? 200);
    const list = [...servers.values()].filter(({ id }) => BigInt(id) > BigInt(after)).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    return Response.json(list.slice(0, limit).map(({ id, name, icon }) => ({ id, name, icon, owner: false, permissions: "0", features: [] })));
  }
  if (method === "DELETE" && place.startsWith("/users/@me/guilds/")) {
    return servers.delete(place.slice("/users/@me/guilds/".length)) ? new Response(null, { status: 204 }) : refusal(404, 10004, "Unknown Guild");
  }

  const [, guildId, what, ...rest] = /^\/guilds\/(\d+)(?:\/([\w-]+))?(?:\/(.+))?$/.exec(place) ?? [];
  if (guildId !== undefined) {
    const server = servers.get(guildId);
    if (!server) return refusal(404, 10004, "Unknown Guild");
    const target = rest[0]?.split("/") ?? [];
    if (method === "GET" && what === undefined) return Response.json(guildPayload(server));
    if (method === "GET" && what === "permissions") {
      const roles = server.members.get(target[1] ?? "");
      if (!roles) return refusal(404, 10007, "Unknown Member");
      const permissions = [guildId, ...roles].reduce((bits, id) => bits | (server.roles.get(id) ?? 0n), 0n);
      return Response.json({ permissions: String(permissions) });
    }
    if (method === "GET" && what === "members" && rest[0] === undefined) {
      const { after = "0", limit = "1" } = Object.fromEntries(new URLSearchParams(query));
      const ids = [...server.members.keys()].filter((id) => BigInt(id) > BigInt(after)).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
      return Response.json(ids.slice(0, Number(limit)).map((id) => memberOf(server, id)));
    }
    if (method === "GET" && what === "members") {
      return server.members.has(target[0] ?? "") ? Response.json(memberOf(server, target[0]!)) : refusal(404, 10007, "Unknown Member");
    }
    if (method === "POST" && what === "channels") {
      const channel = { id: `${guildId}${nextChannel++}`, guild_id: guildId, permission_overwrites: [], position: 0, ...(body as Json) };
      madeChannels.set(channel.id, channel);
      return Response.json(channel);
    }
    if (method === "PATCH" && what === "members") return Response.json(memberOf(server, target[0]!));
    const [memberId = "", , roleId] = what === "members" ? target : [];
    const roles = server.members.get(memberId);
    if (roles && roleId) server.members.set(memberId, [...roles.filter((id) => id !== roleId), ...(method === "PUT" ? [roleId] : [])]);
  }
  const made = method === "GET" && madeChannels.get(place.slice("/channels/".length));
  if (made) return Response.json(made);
  if (method === "GET" && place.endsWith("/messages")) return Response.json([]);
  if (method === "POST" && place.endsWith("/messages")) {
    return Response.json({ id: `6000000000000000${10 + nextMessage++}`, channel_id: place.split("/")[2], author: user(BOT_ID), content: "", timestamp: new Date().toISOString(), embeds: [], attachments: [], mentions: [], components: [], type: 0 });
  }
  return new Response(null, { status: 204 });
}

let open = 0;

async function answer(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = (init.method ?? "GET").toUpperCase();
  // With files, the message itself is one field of a form.
  const text = init.body instanceof FormData ? init.body.get("payload_json") : init.body;
  const body: unknown = typeof text === "string" && text ? JSON.parse(text) : undefined;
  open++;
  try {
    await Promise.resolve();
    if (url.origin === SUPABASE) return answerDatabase(url, method, new Headers(init.headers), body);
    if (!url.href.startsWith(DISCORD)) throw new Error(`A request to somewhere else: ${method} ${url.href}`);
    const path = url.href.slice(DISCORD.length);
    if (method !== "GET") sent.push({ method, path, body });
    return answerDiscord(method, path, body);
  } finally {
    open--;
  }
}
globalThis.fetch = answer as typeof fetch;

/** What the tests need of the client that discord.js keeps to itself. */
interface ClientInternals {
  ws: { status: Status; shards: Map<number, WebSocketShard>; handlePacket(packet: { t: string; d: Json }, shard: WebSocketShard): void };
}

let started: { client: Client<true>; shard: WebSocketShard } | null = null;

/** The bot's own client, connected, with every event listener and command loaded. */
export async function startBot(): Promise<Client<true>> {
  if (started) return started.client;
  const { client } = await import("@/lib/discord-client");
  const { loadCommands } = await import("@/handlers/commandHandler");
  const { loadEvents } = await import("@/handlers/eventHandler");
  // Tests ask more in a second than Discord allows, and would wait for the next one.
  const globalRequestsPerSecond = 100_000;
  Object.assign(client.rest.options, { makeRequest: answer, globalRequestsPerSecond });
  client.rest.globalRemaining = globalRequestsPerSecond;
  client.token = BOT_TOKEN;
  client.rest.setToken(client.token);
  await loadCommands(client);
  await loadEvents(client);

  const { ws } = client as unknown as ClientInternals;
  const shard: WebSocketShard = Reflect.construct(WebSocketShard, [ws, 0]);
  shard.status = Status.Ready;
  ws.shards.set(0, shard);
  Object.assign(shard, { expectedGuilds: new Set() });
  ws.status = Status.Nearly;
  ws.handlePacket({ t: "READY", d: { user: user(BOT_ID), guilds: [], application: { id: BOT_ID, flags: 0 } } }, shard);
  ws.status = Status.Ready;
  started = { client: client as Client<true>, shard };
  return started.client;
}

/** The bot without its event listeners, for tests that call a function themselves. */
export async function startQuietBot(): Promise<Client<true>> {
  const client = await startBot();
  client.removeAllListeners();
  return client;
}

/** One message from Discord's gateway. */
export function gateway(type: string, data: Json): void {
  if (!started) throw new Error("startBot() comes first");
  (started.client as unknown as ClientInternals).ws.handlePacket({ t: type, d: data }, started.shard);
}

/** Waits until the bot has nothing left to ask or send. */
export async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 5; quiet++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (open > 0) quiet = 0;
  }
}

/** Forgets everything between two tests. The servers go too. */
export function resetBot(): void {
  resetDatabase();
  forgetTraces();
  discordAnswers.with = null;
  servers.clear();
  started?.client.guilds.cache.clear();
  started?.client.channels.cache.clear();
  // discord.js throws its token away when Discord answers with a 401.
  started?.client.rest.setToken(BOT_TOKEN);
}

export function forgetTraces(): void {
  for (const list of [sent, tracked, reported, writes, reads]) list.length = 0;
}

const BOT_PERMISSIONS =
  PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles | PermissionFlagsBits.MoveMembers | PermissionFlagsBits.Connect;

/** A server as Discord has it, with the bot, its owner and two members in it. The bot hears nothing about it yet. */
export function makeServer(id: string, patch: Partial<Pick<FakeServer, "name" | "icon" | "ownerId">> = {}): FakeServer {
  const ids = idsIn(id);
  const server: FakeServer = {
    id,
    name: `Server ${id.slice(-1)}`,
    icon: null,
    ownerId: OWNER_ID,
    roles: new Map([
      [id, PermissionFlagsBits.ViewChannel],
      [ids.memberRole, 0n],
      [ids.managerRole, PermissionFlagsBits.ManageGuild],
      [ids.botRole, BOT_PERMISSIONS],
    ]),
    members: new Map([
      [BOT_ID, [ids.botRole]],
      [OWNER_ID, []],
      [MEMBER_ID, []],
      [OTHER_ID, []],
    ]),
    ...patch,
  };
  servers.set(id, server);
  return server;
}

/** The members who have a role in Discord. */
export const membersWith = (guildId: string, roleId: string): string[] =>
  [...(servers.get(guildId)?.members ?? [])].filter(([, roles]) => roles.includes(roleId)).map(([id]) => id);

/** The bot is added to a server: Discord has it, and tells the bot. */
export function joinServer(id: string, patch: Parameters<typeof makeServer>[1] = {}): FakeServer {
  const server = makeServer(id, patch);
  gateway("GUILD_CREATE", guildPayload(server));
  return server;
}

/** The bot is in the server since before it started, so no event says so. */
export function inServer(id: string, patch: Parameters<typeof makeServer>[1] = {}): FakeServer {
  const server = makeServer(id, patch);
  const { ws } = started!.client as unknown as ClientInternals;
  ws.status = Status.Nearly;
  gateway("GUILD_CREATE", guildPayload(server));
  ws.status = Status.Ready;
  return server;
}

export const memberPayload = (guildId: string, id: string, patch: Json = {}): Json => ({ guild_id: guildId, ...memberOf(servers.get(guildId)!, id), ...patch });
export const rolePayload = (id: string, permissions: bigint): Json => roleOf(id, permissions, 1);
export const serverPayload = (guildId: string): Json => guildPayload(servers.get(guildId)!);

export function messagePayload(guildId: string | null, content = "hello", patch: Json = {}): Json {
  const id = `6100000000000000${10 + nextMessage++}`;
  return {
    id,
    channel_id: guildId ? idsIn(guildId).general : "50000000000000001",
    ...(guildId && { guild_id: guildId, member: memberOf(servers.get(guildId)!, MEMBER_ID) }),
    author: user(MEMBER_ID),
    content,
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    embeds: [],
    attachments: [],
    mentions: [],
    mention_roles: [],
    components: [],
    type: 0,
    ...patch,
  };
}

let nextInteraction = 0;

function interactionPayload(guildId: string | null, type: InteractionType, data: Json, patch: Json = {}): Json {
  const channelId = guildId ? idsIn(guildId).general : "50000000000000001";
  const server = guildId ? servers.get(guildId) : undefined;
  return {
    id: `6200000000000000${10 + nextInteraction++}`,
    application_id: BOT_ID,
    type,
    data,
    token: "interaction-token",
    version: 1,
    locale: "en-US",
    app_permissions: "0",
    entitlements: [],
    authorizing_integration_owners: {},
    attachment_size_limit: 1,
    channel_id: channelId,
    channel: { id: channelId, type: guildId ? ChannelType.GuildText : ChannelType.DM },
    ...(server ? { guild_id: guildId, guild_locale: "en-US", member: { ...memberOf(server, MEMBER_ID), permissions: "0" } } : { user: user(MEMBER_ID) }),
    ...patch,
  };
}

/** Somebody uses a slash command. `options` as Discord sends them, a subcommand is one too. `patch` changes the interaction itself, like who it is from. */
export const useCommand = (guildId: string | null, name: string, options: Json[] = [], patch: Json = {}): void =>
  gateway("INTERACTION_CREATE", interactionPayload(guildId, InteractionType.ApplicationCommand, { id: "1", name, type: ApplicationCommandType.ChatInput, options }, patch));

/** Discord asks for suggestions while somebody types a command. */
export const typeCommand = (guildId: string | null, name: string, option: string, value = ""): void =>
  gateway(
    "INTERACTION_CREATE",
    interactionPayload(guildId, InteractionType.ApplicationCommandAutocomplete, { id: "1", name, type: ApplicationCommandType.ChatInput, options: [{ name: option, type: 3, value, focused: true }] }),
  );

/** Somebody picks an entry of the right-click menu on a message. */
export const useMessageMenu = (guildId: string, name: string): void => {
  const message = messagePayload(guildId);
  gateway(
    "INTERACTION_CREATE",
    interactionPayload(guildId, InteractionType.ApplicationCommand, { id: "1", name, type: ApplicationCommandType.Message, target_id: message.id, resolved: { messages: { [String(message.id)]: message } } }),
  );
};

/** Somebody presses a button. `patch` changes the interaction itself, like who it is from or the message the button is under. */
export const pressButton = (guildId: string | null, customId: string, patch: Json = {}): void =>
  gateway("INTERACTION_CREATE", interactionPayload(guildId, InteractionType.MessageComponent, { custom_id: customId, component_type: ComponentType.Button }, { message: messagePayload(guildId, "", { author: user(BOT_ID) }), ...patch }));

/** Somebody sends in a form. `filled`: text fields by their id, or the parts of the form as Discord sends them. */
export const submitForm = (guildId: string | null, customId: string, filled: Record<string, string> | Json[] = {}): void => {
  const components = Array.isArray(filled)
    ? filled
    : Object.entries(filled).map(([custom_id, value], id) => ({ type: ComponentType.Label, id, component: { type: ComponentType.TextInput, id, custom_id, value } }));
  gateway("INTERACTION_CREATE", interactionPayload(guildId, InteractionType.ModalSubmit, { custom_id: customId, components }));
};

export const voicePayload = (guildId: string, userId: string, channelId: string | null): Json => ({
  guild_id: guildId,
  user_id: userId,
  channel_id: channelId,
  session_id: `session-${userId}`,
  member: memberOf(servers.get(guildId)!, userId),
  deaf: false,
  mute: false,
  self_deaf: false,
  self_mute: false,
  self_video: false,
  suppress: false,
  request_to_speak_timestamp: null,
});

/** What the bot told whoever used something: the text of each answer, in order. */
export const answers = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/interactions/"))
    .map(({ body }) => {
      const { data } = body as { data?: { content?: string } };
      return data?.content ?? "";
    });

/** Everything that left the bot, in order of kind: what was saved, sent and tracked. Server ids are left out, so two servers compare. */
export const trace = (guildId: string): string[] => [
  ...writes.map((line) => `database ${line}`),
  ...sent.map(({ method, path }) => `discord ${method} ${path.replaceAll(guildId, "<server>").replace(/\/interactions\/.*/, "/interactions").replace(/6\d{17}/g, "<message>")}`),
  ...tracked.map(({ event }) => `posthog ${event}`),
];
