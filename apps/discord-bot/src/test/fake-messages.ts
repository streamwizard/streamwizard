import { PermissionFlagsBits } from "discord.js";
import type { BuiltMessage, MessageButton, MessageElement } from "@repo/discord-message";
import * as bot from "./fake-bot";

// Only for tests: Discord's side of messages, on top of fake-bot.ts. It keeps
// what is in every channel, and gives back the message it already has for a
// nonce it knows, the way Discord does for a few minutes.

export interface FakePost {
  id: string;
  channelId: string;
  /** Sent on to the servers that follow the channel. */
  isPublished?: boolean;
  body: { embeds?: { description?: string }[]; nonce?: string; enforce_nonce?: boolean; [other: string]: unknown };
}

/** The messages that are in Discord now, oldest first. */
export const posted: FakePost[] = [];
/** Set to answer a request that changes something yourself, before anything happens. Null: it works. */
export const messageAnswers: { with: ((method: string, path: string, body: FakePost["body"]) => Response | null) | null } = { with: null };

export const postsIn = (channelId: string): FakePost[] => posted.filter((post) => post.channelId === channelId);
/** Somebody deletes the oldest messages in a channel, or all of them. The bot isn't told. */
export function deletePosts(channelId: string, count = Number.POSITIVE_INFINITY): void {
  for (const post of postsIn(channelId).slice(0, count)) posted.splice(posted.indexOf(post), 1);
}
/** The text of every message in a channel, in order. */
export const textsIn = (channelId: string): string[] => postsIn(channelId).map(({ body }) => (body.embeds ?? []).map((embed) => embed.description).join("\n"));

export const refusal = (status: number, code: number): Response => Response.json({ code, message: `code ${code}` }, { status });
/** Discord has a fault. discord.js tries again by itself, straight away, before it gives up. */
export const fault = (): Response => new Response("", { status: 500 });

let nextId = 0;

function answer(method: string, path: string): Response | null {
  const body = (method === "GET" ? {} : (bot.sent.at(-1)?.body ?? {})) as FakePost["body"];
  const own = messageAnswers.with?.(method, path, body);
  if (own) return own;
  const [, channelId, messageId, crosspost] = /^\/channels\/(\d+)\/messages(?:\/(\d+)(\/crosspost)?)?$/.exec(path) ?? [];
  if (!channelId || (method === "GET" && !messageId)) return null;

  const json = ({ id, isPublished, body: { nonce, flags } }: FakePost) =>
    Response.json({ id, channel_id: channelId, author: { id: bot.BOT_ID, username: "bot", discriminator: "0" }, content: "", nonce, timestamp: new Date().toISOString(), embeds: [], attachments: [], mentions: [], components: [], type: 0, flags: (isPublished ? 1 : 0) | Number(flags ?? 0) });

  if (method === "POST" && !crosspost) {
    const known = body.enforce_nonce ? postsIn(channelId).find((post) => post.body.nonce === body.nonce) : undefined;
    if (known) return json(known);
    const post = { id: `6500000000000000${100 + nextId++}`, channelId, body };
    posted.push(post);
    return json(post);
  }
  const post = postsIn(channelId).find(({ id }) => id === messageId);
  if (!post) return refusal(404, 10008);
  if (method === "DELETE") {
    posted.splice(posted.indexOf(post), 1);
    return new Response(null, { status: 204 });
  }
  if (crosspost) post.isPublished = true;
  else post.body = { ...post.body, ...body };
  return json(post);
}

/** After resetBot(). */
export function resetMessages(): void {
  posted.length = 0;
  messageAnswers.with = null;
  bot.discordAnswers.with = answer;
}

const { ViewChannel, SendMessages, EmbedLinks, AttachFiles } = PermissionFlagsBits;
const POSTING = ViewChannel | SendMessages | EmbedLinks | AttachFiles;

/** The bot is in this server, and may post messages there. */
export function serverForMessages(id: string): void {
  const server = bot.makeServer(id);
  server.roles.set(id, 0n);
  server.roles.set(bot.idsIn(id).botRole, POSTING);
  bot.gateway("GUILD_CREATE", bot.serverPayload(id));
}

/** Somebody takes these permissions off the bot. */
export const takeFromBot = (id: string, permissions: bigint): void =>
  bot.gateway("GUILD_ROLE_UPDATE", { guild_id: id, role: bot.rolePayload(bot.idsIn(id).botRole, POSTING & ~permissions) });

/** Whether the bot may post embeds and banners in a server. Not every server lets it. */
export function letEmbed(guildId: string, may: boolean): void {
  const { botRole } = bot.idsIn(guildId);
  const { roles } = bot.servers.get(guildId)!;
  const others = roles.get(botRole)! & ~(EmbedLinks | AttachFiles);
  roles.set(botRole, may ? others | EmbedLinks | AttachFiles : others);
  bot.gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: { ...bot.rolePayload(botRole, roles.get(botRole)!), position: 9, managed: true } });
}

export const embed = (id: string, description: string): MessageElement => ({ id, type: "embed", title: "", description, color: 0x9146ff, fields: [], footer: "" });
export const buttons = (...row: MessageButton[]): MessageElement => ({ id: "row", type: "buttons", buttons: row });
export const linkButton: MessageButton = { id: "b1", kind: "link", label: "Site", url: "https://example.com" };

export const design = (...elements: MessageElement[]): BuiltMessage => ({ version: 1, themeId: "classic", elements });
/** Makes two messages in Discord: buttons are at the bottom of one. */
export const designOfTwo = (first: string, second: string): BuiltMessage => design(embed("e1", first), buttons(linkButton), embed("e2", second));
