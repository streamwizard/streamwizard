import { randomUUID } from "node:crypto";
import { type BaseMessageOptions, DiscordAPIError, RESTJSONErrorCodes, type Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import type { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { reportError } from "@repo/sentry";
import { anyStateRoute, BotRefusalError, NOT_IN_SERVER, type ServerRoute } from "@/http/server-route";
import { isMessageChannel, type MessageChannel } from "@/lib/channel-checks";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { saveAfterSend } from "@/lib/save-after-send";
import { getServerAccess } from "@/modules/servers/access";
import { findPostPlace, POST_PERMISSIONS, postProblem } from "@/modules/welcome/post-place";

// A message with buttons that a server has at most once, and that the streamer
// puts in a channel from the dashboard. When somebody deletes it in Discord, it
// stays away until the streamer posts it again.

export interface Posted {
  channelId: string;
  messageId: string;
}

export interface PlacedMessage {
  /** For the nonce and error reports. */
  name: string;
  /** What it says now. */
  message(guildId: string): Promise<BaseMessageOptions> | BaseMessageOptions;
  read(guildId: string): Promise<Posted | null>;
  save(guildId: string, posted: Posted | null): Promise<void>;
}

const PAUSED = "The bot is paused in this server, so it can't post this now. Open the server's page to see why.";

/** The dashboard's way to post, move or take one away. */
export const placeRoute = (route: typeof SERVER_ROUTES.linkPanel | typeof SERVER_ROUTES.queueCard, place: (guild: Guild, channelId: string | null) => Promise<Place>): ServerRoute =>
  // Taking the message away also works in a server where nothing new may start.
  anyStateRoute(route, async ({ client, guildId, body: { channelId } }) => {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) throw new BotRefusalError("not_in_server", NOT_IN_SERVER);
    if (channelId && (await getServerAccess(guildId)).kind !== "active") throw new BotRefusalError("ended", PAUSED);
    return { ok: true as const, ...(await place(guild, channelId)) };
  });

/** Where the message is now. Both null: nowhere. */
export type Place = { channelId: string; messageId: string } | { channelId: null; messageId: null };

const isCode = (error: unknown, ...codes: number[]) => error instanceof DiscordAPIError && codes.includes(Number(error.code));

/**
 * Makes the function that posts the message in a channel, moves it there, or
 * takes it away with `null`. That one throws a BotRefusalError with what the
 * streamer can do about it, and any other error when Discord or the database
 * gave no usable answer.
 */
export function createPlacedMessage(kind: PlacedMessage) {
  /** Per server: two at once would both find no message and post one each. */
  const alone = createOneAtATime();
  return async (guild: Guild, channelId: string | null): Promise<Place> => {
    const place = await alone(guild.id, () => (channelId ? post(kind, guild, channelId) : takeAway(kind, guild)));
    if (!place) throw new BotRefusalError("busy", "The bot is already working on this message. Give it a moment.");
    return place;
  };
}

async function post(kind: PlacedMessage, guild: Guild, channelId: string): Promise<Place> {
  const place = await findPostPlace(guild, channelId, ["view", "send"]);
  if ("problem" in place) {
    if (place.problem === "channel_gone")
      throw new BotRefusalError("channel", "That channel is gone, or it isn't a text channel. Pick another one.");
    // Of a channel the bot can't see, Discord also hides the name.
    if (place.name === null || place.missing.includes(POST_PERMISSIONS.view[1]))
      throw new BotRefusalError("channel", "The bot can't see that channel. Give it View Channel there.");
    throw new BotRefusalError("channel", `The bot is missing ${place.missing.join(" and ")} in #${place.name}.`);
  }

  const { channel } = place;
  const [old, message] = await Promise.all([kind.read(guild.id), kind.message(guild.id)]);
  if (old?.channelId === channel.id && (await refresh(channel, old.messageId, message))) return old;

  let messageId: string;
  // discord.js sends again when Discord's answer gets lost. With a nonce that isn't a second message.
  const nonce = discordNonce(kind.name, randomUUID());
  try {
    ({ id: messageId } = await channel.send({ ...message, nonce, enforceNonce: true }));
  } catch (error) {
    const problem = postProblem(error);
    if (!problem || problem === "message_refused") throw error;
    throw new BotRefusalError(
      "channel",
      `Discord doesn't let the bot post in #${channel.name}. Check its permissions there.`,
    );
  }

  const now = { channelId: channel.id, messageId };
  try {
    await saveAfterSend(() => kind.save(guild.id, now));
  } catch (error) {
    // Nobody would know about this message, so nobody could move it or take it away.
    await channel.messages.delete(messageId).catch(() => {});
    throw error;
  }

  if (old && !(await isRemoved(kind, guild, old))) {
    throw new BotRefusalError(
      "partly_sent",
      `The message is in #${channel.name} now, but the bot couldn't delete the old one. Delete that one yourself in Discord.`,
    );
  }
  return now;
}

/** Any no counts here: the new message is there and saved, so nothing would ever try the old one again. */
async function isRemoved(kind: PlacedMessage, guild: Guild, old: Posted): Promise<boolean> {
  try {
    return await remove(guild, old);
  } catch (error) {
    reportError(error, "discord-bot placed message: remove the old one", { guildId: guild.id, name: kind.name });
    return false;
  }
}

/** Brings the message in this channel up to date. False when it isn't there any more. */
async function refresh(channel: MessageChannel, messageId: string, message: BaseMessageOptions): Promise<boolean> {
  try {
    await channel.messages.edit(messageId, message);
    return true;
  } catch (error) {
    if (isCode(error, RESTJSONErrorCodes.UnknownMessage)) return false;
    throw error;
  }
}

async function takeAway(kind: PlacedMessage, guild: Guild): Promise<Place> {
  const old = await kind.read(guild.id);
  const isGone = !old || (await remove(guild, old));
  // Forgotten either way: asking again wouldn't change what the bot can see.
  await kind.save(guild.id, null);
  if (!isGone)
    throw new BotRefusalError(
      "other",
      "The bot can't see the channel of this message any more. Delete the message yourself in Discord.",
    );
  return { channelId: null, messageId: null };
}

/** Whether the message is out of Discord. The bot may always delete its own, in a channel it can see. */
async function remove(guild: Guild, { channelId, messageId }: Posted): Promise<boolean> {
  try {
    const channel = await guild.channels.fetch(channelId);
    if (isMessageChannel(channel)) await channel.messages.delete(messageId);
    return true;
  } catch (error) {
    if (isCode(error, RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel)) return true;
    if (isCode(error, RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions)) return false;
    throw error;
  }
}
