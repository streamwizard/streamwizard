import { afterEach, beforeEach } from "bun:test";
import type { LinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import type { WorkflowMessageInput } from "@repo/supabase/queries/discord/servers/workflow-messages";
import type { WorkflowRoleRequest } from "@repo/supabase/queries/discord/servers/role-grants";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import { ctx, servicesWith } from "../twitch/test-kit";
import type { StepServices } from "../types";

/**
 * Shared setup for the Discord step tests: a small Discord that answers our
 * bot's requests the way the real one does, and our own rows in memory. The
 * steps run on the real client, so a test sees what is sent to Discord.
 */

/** The streamer's server, a second one of theirs, and one of another streamer that the bot is in too. */
export const MINE = "100000000000000001";
export const MINE_TOO = "100000000000000002";
export const THEIRS = "100000000000000009";

export const BOT = "200000000000000001";
export const OWNER = "200000000000000002";
export const VIEWER = "200000000000000003";

export const CHAT = "300000000000000001";
export const NEWS = "300000000000000002";
export const FORUM = "300000000000000003";
export const VOICE = "300000000000000004";
export const CHAT_TOO = "300000000000000005";
export const THEIR_CHAT = "300000000000000009";
export const MEDIA = "300000000000000006";
export const THEIR_FORUM = "300000000000000008";
/** The bot can't see this one. */
export const HIDDEN = "300000000000000010";

/** The tags of a forum. */
export const TAG_LIVE = "600000000000000001";
export const TAG_NEWS = "600000000000000002";

export const VIP = "400000000000000001";
export const HIGH = "400000000000000002";
export const MOD = "400000000000000003";
export const STAFF = "400000000000000004";
export const VIP_TOO = "400000000000000005";
export const THEIR_ROLE = "400000000000000009";
const BOT_ROLE = "400000000000000010";

const MANAGE_ROLES = String(1n << 28n);
const MANAGE_MESSAGES = String(1n << 13n);

type Role = { id: string; name: string; position: number; managed: boolean; mentionable: boolean; permissions: string };
type Guild = { id: string; owner_id: string; roles: Role[]; members: Record<string, string[]> };
type Message = { id: string; channel: string; nonce?: string; body: Record<string, unknown> };
type Event = { id: string; guild: string; creator_id: string; name: string; scheduled_start_time: string; entity_metadata: { location: string } };

const role = (id: string, name: string, position: number, over: Partial<Role> = {}): Role => ({ id, name, position, managed: false, mentionable: false, permissions: "0", ...over });

function guild(id: string, roles: Role[]): Guild {
  return {
    id,
    owner_id: OWNER,
    roles: [role(id, "@everyone", 0), role(BOT_ROLE, "StreamWizard", 10, { managed: true, permissions: MANAGE_ROLES }), ...roles],
    members: { [BOT]: [BOT_ROLE], [OWNER]: [], [VIEWER]: [] },
  };
}

const channel = (id: string, guild_id: string, type = 0) => ({ id, guild_id, type, name: `channel-${id.slice(-2)}`, parent_id: null, position: 0 });
const forum = (id: string, guild_id: string) => ({
  ...channel(id, guild_id, 15),
  flags: 0,
  available_tags: [
    { id: TAG_LIVE, name: "Live", moderated: false },
    { id: TAG_NEWS, name: "News", moderated: false },
  ],
});

const refuse = (status: number, code: number) => Response.json({ message: "Refused", code }, { status });
const gone = (code: number) => refuse(404, code);

function world() {
  return {
    guilds: {
      [MINE]: guild(MINE, [role(VIP, "VIP", 3), role(HIGH, "Admin", 20), role(MOD, "Mod", 4, { permissions: MANAGE_MESSAGES }), role(STAFF, "Ticket staff", 2)]),
      [MINE_TOO]: guild(MINE_TOO, [role(VIP_TOO, "VIP too", 3)]),
      [THEIRS]: guild(THEIRS, [role(THEIR_ROLE, "Regular", 3)]),
    } as Record<string, Guild>,
    channels: Object.fromEntries(
      [channel(CHAT, MINE), channel(NEWS, MINE, 5), forum(FORUM, MINE), channel(MEDIA, MINE, 16), channel(VOICE, MINE, 2), channel(CHAT_TOO, MINE_TOO), channel(THEIR_CHAT, THEIRS), forum(THEIR_FORUM, THEIRS)].map(
        (c) => [c.id, c],
      ),
    ) as Record<string, ReturnType<typeof channel> & Partial<ReturnType<typeof forum>>>,
    /** What Discord adds about a member, by their id. */
    memberDetails: {} as Record<string, Record<string, unknown>>,
    /** Every question gets a server error. */
    silent: false,
    /** What the bot may do in a channel, where a test says so. */
    channelPermissions: "0",
    /** What a member may do in a channel, by their id. */
    memberPermissions: {} as Record<string, string>,
    messages: [] as Message[],
    /** Threads by id, with the message they started at. */
    threads: [] as { id: string; parent: string; name: string; at: string | null; body: Record<string, unknown> }[],
    events: [] as Event[],
    /** The messages whose poll is over. */
    endedPolls: [] as string[],
    /** The messages that are pinned. */
    pinned: [] as string[],
    /** The messages that went to the servers that follow their channel. */
    published: [] as string[],
    /** Discord publishes nothing more in this hour. */
    hourIsFull: false,
  };
}

export type SentRequest = { method: string; path: string; body: Record<string, unknown>; reason: string | null };

export function fakeDiscord() {
  const realFetch = globalThis.fetch;
  const tokenBefore = process.env.DISCORD_BOT_TOKEN;
  const state = { ...world(), changes: [] as SentRequest[], troubles: [] as (() => Response)[], lost: 0, lastId: 0 };

  const nextId = () => `900000000000000${String(++state.lastId).padStart(3, "0")}`;

  function answer(method: string, path: string, body: Record<string, unknown>): Response {
    const [root, id = "", part, partId = "", deeper = "", deeperId = ""] = path.slice(1).split("/");
    if (root === "users") return Response.json({ id: BOT });
    if (root === "channels") {
      if (id === HIDDEN) return refuse(403, 50001);
      const found = state.channels[id];
      const thread = state.threads.find((t) => t.id === id);
      if (!found && !thread) return gone(10003);
      if (!part && method === "DELETE") {
        state.threads = state.threads.filter((t) => t !== thread);
        state.messages = state.messages.filter((m) => m.channel !== id);
        return Response.json({ id });
      }
      if (!part) return Response.json(found ?? { ...channel(id, state.channels[thread!.parent]!.guild_id, 11), parent_id: thread!.parent });
      if (part === "permissions") {
        if (deeper === BOT) return Response.json({ permissions: state.channelPermissions });
        const { guild_id: guild } = found ?? state.channels[thread!.parent]!;
        return state.guilds[guild]?.members[deeper] ? Response.json({ permissions: state.memberPermissions[deeper] ?? "0" }) : gone(10007);
      }
      if (part === "threads") {
        const made = { id: nextId(), parent: id, name: String(body.name), at: null, body };
        state.threads.push(made);
        const first = body.message ? { message: { id: made.id } } : {};
        if (body.message) state.messages.push({ id: made.id, channel: made.id, body: body.message as Record<string, unknown> });
        return Response.json({ id: made.id, name: made.name, type: body.type ?? 11, parent_id: id, ...first });
      }
      if (part === "messages" && !partId) {
        const same = state.messages.find((m) => m.channel === id && m.nonce !== undefined && m.nonce === body.nonce);
        if (same && body.enforce_nonce) return Response.json({ id: same.id });
        const sent = { id: nextId(), channel: id, nonce: body.nonce as string | undefined, body };
        state.messages.push(sent);
        return Response.json({ id: sent.id });
      }
      const isPin = part === "messages" && partId === "pins";
      const message = state.messages.find((m) => m.channel === id && m.id === (isPin ? deeper : partId));
      if (isPin && method === "PUT") {
        if (!message) return gone(10008);
        state.pinned = [...new Set([...state.pinned, message.id])];
        return new Response(null, { status: 204 });
      }
      if (part === "polls") {
        if (!message) return gone(10008);
        if (state.endedPolls.includes(partId)) return refuse(400, 520001);
        state.endedPolls.push(partId);
        return Response.json({ id: partId });
      }
      if (!message) return gone(10008);
      if (deeper === "threads") {
        if (state.threads.some((t) => t.at === partId)) return refuse(400, 160004);
        // Discord gives the thread the id of its message.
        state.threads.push({ id: partId, parent: id, name: String(body.name), at: partId, body });
        return Response.json({ id: partId, name: body.name, type: 11, parent_id: id });
      }
      if (deeper === "crosspost") {
        if (state.hourIsFull) return Response.json({ message: "slow down", retry_after: 1800 }, { status: 429 });
        state.published.push(partId);
        return Response.json({ id: partId });
      }
      if (method === "DELETE") state.messages.splice(state.messages.indexOf(message), 1);
      else message.body = body;
      return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: message.id });
    }
    const server = state.guilds[id];
    if (!server) return gone(10004);
    if (!part) return Response.json({ id, owner_id: server.owner_id, name: "A server" });
    if (part === "roles") return Response.json(server.roles);
    if (part === "scheduled-events") {
      if (method === "GET") return Response.json(state.events.filter((e) => e.guild === id));
      const made = { ...(body as unknown as Event), id: nextId(), guild: id, creator_id: BOT };
      state.events.push(made);
      return Response.json(made);
    }
    if (part === "members") {
      const held = server.members[partId];
      if (!held) return gone(10007);
      if (deeper === "roles") {
        server.members[partId] = method === "PUT" ? [...held, deeperId] : held.filter((r) => r !== deeperId);
        return new Response(null, { status: 204 });
      }
      return Response.json({ roles: held, nick: null, user: { id: partId, username: `user${partId.slice(-1)}`, global_name: `User ${partId.slice(-1)}` }, ...state.memberDetails[partId] });
    }
    throw new Error(`The fake Discord has no answer for ${method} ${path}`);
  }

  beforeEach(() => {
    Object.assign(state, world(), { changes: [], troubles: [], lost: 0, lastId: 0 });
    // The first part of a bot's token is its id.
    process.env.DISCORD_BOT_TOKEN = `${Buffer.from(BOT).toString("base64")}.for.tests`;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const { pathname, origin } = new URL(url);
      if (origin !== "https://discord.com") throw new Error(`A request to somewhere else: ${origin}`);
      const method = init.method ?? "GET";
      const path = pathname.replace("/api/v10", "");
      const body = init.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
      if (state.silent) return refuse(503, 0);
      if (method === "GET") return answer(method, path, body);
      const trouble = state.troubles.shift();
      if (trouble) return trouble();
      state.changes.push({ method, path, body, reason: new Headers(init.headers).get("x-audit-log-reason") });
      const done = answer(method, path, body);
      if (state.lost === 0) return done;
      state.lost--;
      throw Object.assign(new Error("The socket connection was closed unexpectedly"), { code: "ECONNRESET" });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (tokenBefore === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = tokenBefore;
  });

  return {
    /** What there is in Discord now. */
    state,
    /** Every change that reached Discord, in order. */
    get changes(): SentRequest[] {
      return state.changes;
    },
    /** The next change is refused by Discord, or answered with a server error. */
    refuseNext: (status: number, code: number) => void state.troubles.push(() => refuse(status, code)),
    slowDownNext: (seconds: number) => void state.troubles.push(() => Response.json({ message: "slow down", retry_after: seconds }, { status: 429 })),
    /** The next change is done, but its answer never gets back. */
    loseNextAnswer: () => void state.lost++,
  };
}

export type FakeRows = {
  /** The servers per StreamWizard account. */
  servers: Record<string, string[]>;
  linked: LinkedViewer[];
  reserved: string[];
  messages: WorkflowMessageInput[];
  requested: WorkflowRoleRequest[];
  /** What was saved about roles, in order. */
  roleLog: string[];
};

/** Services with our own rows in memory. `twitch`: the parts of the Twitch client a test touches. */
export function discordServices(over: Partial<FakeRows> = {}, twitch: Record<string, unknown> = {}): { rows: FakeRows; services: StepServices } {
  const rows: FakeRows = { servers: { [ctx.userId]: [MINE] }, linked: [], reserved: [STAFF], messages: [], requested: [], roleLog: [], ...over };
  const services: StepServices = {
    ...servicesWith(twitch),
    lostAnswers: createRateLimits(memoryStore()).lostAnswers,
    discord: {
      botId: BOT,
      servers: async (userId) => (rows.servers[userId] ?? []).map((id) => ({ id, name: `Server ${id.slice(-1)}`, addedBy: OWNER })),
      linkedViewer: async (userId, account) =>
        rows.linked.find(
          (v) =>
            v.guildIds.some((id) => rows.servers[userId]?.includes(id)) &&
            ("twitchUserId" in account ? v.twitch_user_id === account.twitchUserId : v.discord_user_id === account.discordUserId),
        ) ?? null,
      reservedRoleIds: async () => rows.reserved,
      requestRole: async (request) => {
        if (rows.requested.some((r) => r.runId === request.runId && r.stepId === request.stepId)) return false;
        rows.requested.push(request);
        return true;
      },
      endRoleGrants: async ({ discordUserId, twitchUserId, roleId }) => {
        rows.roleLog.push(`end ${discordUserId ?? "-"} ${twitchUserId ?? "-"} ${roleId}`);
        return 0;
      },
      markRoleChanges: async ({ discordUserId, roleIds }) => void rows.roleLog.push(`mark ${discordUserId} ${roleIds.join()}`),
      recordMessage: async (message) => void rows.messages.push(message),
      findMessage: async ({ workflowId, userId, messageId }) => {
        const found = rows.messages.find((m) => m.workflowId === workflowId && m.userId === userId && m.messageId === messageId);
        return found
          ? { guild_id: found.guildId, channel_id: found.channelId, message_id: messageId, workflow_id: workflowId, user_id: userId, created_at: new Date(0).toISOString() }
          : null;
      },
      forgetMessage: async ({ messageId }) => void (rows.messages = rows.messages.filter((m) => m.messageId !== messageId)),
    },
  };
  return { rows, services };
}
