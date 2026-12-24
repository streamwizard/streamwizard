import { PermissionFlagsBits, type Client } from "discord.js";
import { discordAnswers, gateway, idsIn, rolePayload, sent, servers, startBot } from "@/test/fake-bot";

// Only for tests: what stays in Discord after the bot sent, edited or deleted
// a message, or changed a role. On top of test/fake-bot.ts, which has the
// servers and members and records every request.

export interface PostedMessage {
  id: string;
  channelId: string;
  body: Record<string, unknown>;
}

/** The messages that are in Discord now, oldest first. */
export const posted: PostedMessage[] = [];

/** Set to refuse a request with an answer of Discord. Null: it goes through. */
export const refusing: { with: ((method: string, path: string) => { status: number; code: number } | null) | null } = {
  with: null,
};

const byNonce = new Map<string, string>();
let nextId = 0;

const refusal = ({ status, code }: { status: number; code: number }) =>
  Response.json({ code, message: "No" }, { status });
const gone = () => refusal({ status: 404, code: 10008 });
const answerOf = (message: PostedMessage) =>
  Response.json({
    id: message.id,
    channel_id: message.channelId,
    author: { id: "80000000000000000", username: "bot", discriminator: "0", avatar: null },
    content: "",
    timestamp: "2026-12-24T12:00:00.000Z",
    embeds: [],
    attachments: [],
    mentions: [],
    components: [],
    type: 0,
  });

function changeRole(method: string, path: string): Response | null {
  const [, guildId = "", memberId = "", roleId = ""] =
    /^\/guilds\/(\d+)\/members\/(\d+)\/roles\/(\d+)$/.exec(path) ?? [];
  const roles = servers.get(guildId)?.members.get(memberId);
  if (!roles) return null;
  const others = roles.filter((id) => id !== roleId);
  servers.get(guildId)?.members.set(memberId, method === "PUT" ? [...others, roleId] : others);
  return new Response(null, { status: 204 });
}

function answer(method: string, path: string): Response | null {
  const no = refusing.with?.(method, path);
  if (no) return refusal(no);
  if (path.includes("/roles/")) return changeRole(method, path);

  const [, channelId = "", messageId] = /^\/channels\/(\d+)\/messages(?:\/(\d+))?$/.exec(path) ?? [];
  if (!channelId) return null;
  const body = (sent.at(-1)?.body ?? {}) as Record<string, unknown>;
  if (method === "POST") {
    const nonce = body.enforce_nonce === true ? String(body.nonce) : null;
    const existing = nonce && posted.find((message) => message.id === byNonce.get(nonce));
    if (existing) return answerOf(existing);
    const message = { id: `6300000000000000${10 + nextId++}`, channelId, body };
    if (nonce) byNonce.set(nonce, message.id);
    posted.push(message);
    return answerOf(message);
  }
  const message = posted.find((one) => one.id === messageId);
  if (!message) return gone();
  if (method === "PATCH") message.body = { ...message.body, ...body };
  if (method === "DELETE") posted.splice(posted.indexOf(message), 1);
  return method === "DELETE" ? new Response(null, { status: 204 }) : answerOf(message);
}

/** Call it before each test, after resetBot(). */
export function resetChannels(): void {
  posted.length = 0;
  byNonce.clear();
  refusing.with = null;
  discordAnswers.with = answer;
}

/** The bot without its event listeners, for tests that call a function themselves. */
export async function startQuietBot(): Promise<Client<true>> {
  const client = await startBot();
  client.removeAllListeners();
  return client;
}

const EMBEDS = PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles;

/** Whether the bot may post embeds and banners in a server. Not every server lets it. */
export function letEmbed(guildId: string, may: boolean): void {
  const { botRole } = idsIn(guildId);
  const roles = servers.get(guildId)!.roles;
  roles.set(botRole, may ? roles.get(botRole)! | EMBEDS : roles.get(botRole)! & ~EMBEDS);
  gateway("GUILD_ROLE_UPDATE", {
    guild_id: guildId,
    role: { ...rolePayload(botRole, roles.get(botRole)!), position: 9, managed: true },
  });
}

/** The members who have a role in Discord. */
export const membersWith = (guildId: string, roleId: string): string[] =>
  [...(servers.get(guildId)?.members ?? [])].filter(([, roles]) => roles.includes(roleId)).map(([id]) => id);
