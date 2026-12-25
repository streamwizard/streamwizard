import { createHash } from "node:crypto";
import { DiscordApi, getDiscordChannelMemberPermissions, type DiscordMessage, type DiscordMessageBody } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import { botUserId } from "@/modules/discord-servers/bot-user";
import { takeTurn } from "@/modules/discord-servers/discord-pace";

// Finds a message of ours in its channel. For a post whose answer got lost:
// after a few minutes Discord no longer recognises its nonce, and a message
// that is read later doesn't have it.

/** Messages in one answer of Discord. */
const PER_REQUEST = 100;
/** How many of the newest messages to look at. Nearly always the first number is enough. */
const LOOK_AT = [PER_REQUEST, 5 * PER_REQUEST];
/** Our clock and Discord's aren't the same. */
const CLOCKS_DIFFER_MS = 60_000;

/** How to recognise it. A message with components has our number on the first one, a plain message has a line that no other has. */
export type MessageMark = { componentId: number } | { says: string };

/** The number for the message with this nonce. High, because Discord counts from 1 for the components that don't have one. */
export const componentIdFor = (nonce: string): number =>
  (createHash("sha256").update(nonce).digest().readUInt32BE() | 0x40000000) & 0x7fffffff;

/** The same message with that number on its first component. Discord keeps it there and shows it to nobody. */
export function withComponentId<Message extends DiscordMessageBody>(message: Message, componentId: number): Message {
  const [first, ...others] = message.components ?? [];
  return first ? { ...message, components: [Object.assign({}, first, { id: componentId }), ...others] } : message;
}

const firstComponentOf = (message: DiscordMessage): unknown =>
  "components" in message && Array.isArray(message.components) ? message.components[0] : undefined;

function numberOn(component: unknown): number | null {
  if (typeof component !== "object" || component === null || !("id" in component)) return null;
  return typeof component.id === "number" ? component.id : null;
}

/**
 * The id of a message of the bot that was sent after `since`. Null: it isn't
 * there. "unknown": the channel doesn't show enough to tell. Throws a
 * DiscordApiError when Discord doesn't answer, or doesn't let the bot in. The
 * caller took a turn for the first request.
 */
export async function findMessage(
  { guildId, channelId, since }: { guildId: string; channelId: string; since: Date },
  mark: MessageMark,
): Promise<string | null | "unknown"> {
  const from = since.getTime() - CLOCKS_DIFFER_MS;
  const isIt = (message: DiscordMessage) =>
    "says" in mark ? message.content.split("\n").includes(mark.says) : numberOn(firstComponentOf(message)) === mark.componentId;

  for (const max of LOOK_AT) {
    if (max > PER_REQUEST) await takeMoreTurns(max / PER_REQUEST);
    const messages = await new DiscordApi({ guildId }).guilds.listChannelMessages(channelId, max);
    // The channel is gone, with everything in it.
    if (!messages) return null;
    // Discord shows nothing at all to a bot that may not read what was said before.
    const [oldest] = messages;
    if (!oldest) return (await mayReadHistory(channelId)) ? null : "unknown";

    const ours = messages.filter((message) => message.author.id === botUserId() && Date.parse(message.timestamp) >= from);
    const found = ours.find(isIt);
    if (found) return found.id;
    // One of ours without any number: then Discord didn't keep the one we gave either.
    if ("componentId" in mark && ours.some((message) => firstComponentOf(message) && numberOn(firstComponentOf(message)) === null)) return "unknown";
    if (messages.length < max || Date.parse(oldest.timestamp) < from) return null;
  }
  return "unknown";
}

const takeMoreTurns = (count: number) => Promise.all(Array.from({ length: count }, () => takeTurn("rest", { isPatient: true })));

async function mayReadHistory(channelId: string): Promise<boolean> {
  const botId = botUserId();
  await takeMoreTurns(1);
  return botId !== null && hasPermission(await getDiscordChannelMemberPermissions(channelId, botId), DiscordPermission.ReadMessageHistory);
}
