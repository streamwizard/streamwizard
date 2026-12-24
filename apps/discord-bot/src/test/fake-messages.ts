import { PermissionFlagsBits } from "discord.js";
import type { BuiltMessage, MessageButton, MessageElement } from "@repo/discord-message";
import * as bot from "./fake-bot";

// Only for tests: Discord's side of messages, on top of fake-bot.ts. It keeps
// what is in every channel, and gives back the message it already has for a
// nonce it knows, the way Discord does for a few minutes.

export interface FakePost {
  id: string;
  body: { embeds?: { description?: string }[]; nonce?: string; enforce_nonce?: boolean; allowed_mentions?: unknown };
}

const channels = new Map<string, FakePost[]>();
/** Set to answer a new message, a change or a delete yourself. Null: it works. */
export const messageAnswers: { with: ((method: string, path: string, body: FakePost["body"]) => Response | null) | null } = { with: null };

export const postsIn = (channelId: string): FakePost[] => channels.get(channelId) ?? [];
/** The text of every message in a channel, in order. */
export const textsIn = (channelId: string): string[] => postsIn(channelId).map(({ body }) => (body.embeds ?? []).map((embed) => embed.description).join("\n"));

export const refusal = (status: number, code: number): Response => Response.json({ code, message: `code ${code}` }, { status });
/** Discord has a fault. discord.js tries again by itself, straight away, before it gives up. */
export const fault = (): Response => new Response("", { status: 500 });

let nextId = 0;

function answer(method: string, path: string): Response | null {
  const [, channelId, messageId] = /^\/channels\/(\d+)\/messages(?:\/(\d+))?$/.exec(path) ?? [];
  if (!channelId || method === "GET") return null;
  const body = (bot.sent.at(-1)?.body ?? {}) as FakePost["body"];
  const posts = channels.get(channelId) ?? [];
  channels.set(channelId, posts);
  const own = messageAnswers.with?.(method, path, body);
  if (own) return own;

  const json = ({ id, body: { nonce } }: FakePost) =>
    Response.json({ id, channel_id: channelId, author: { id: bot.BOT_ID, username: "bot", discriminator: "0" }, content: "", nonce, timestamp: new Date().toISOString(), embeds: [], attachments: [], mentions: [], components: [], type: 0, flags: 0 });

  if (method === "POST") {
    const known = body.enforce_nonce ? posts.find((post) => post.body.nonce === body.nonce) : undefined;
    if (known) return json(known);
    const post = { id: `6500000000000000${100 + nextId++}`, body };
    posts.push(post);
    return json(post);
  }
  const post = posts.find(({ id }) => id === messageId);
  if (!post) return refusal(404, 10008);
  if (method === "DELETE") {
    posts.splice(posts.indexOf(post), 1);
    return new Response(null, { status: 204 });
  }
  post.body = body;
  return json(post);
}

/** After resetBot(). */
export function resetMessages(): void {
  channels.clear();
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

export const embed = (id: string, description: string): MessageElement => ({ id, type: "embed", title: "", description, color: 0x9146ff, fields: [], footer: "" });
export const buttons = (...row: MessageButton[]): MessageElement => ({ id: "row", type: "buttons", buttons: row });
export const linkButton: MessageButton = { id: "b1", kind: "link", label: "Site", url: "https://example.com" };

export const design = (...elements: MessageElement[]): BuiltMessage => ({ version: 1, themeId: "classic", elements });
/** Makes two messages in Discord: buttons are at the bottom of one. */
export const designOfTwo = (first: string, second: string): BuiltMessage => design(embed("e1", first), buttons(linkButton), embed("e2", second));
