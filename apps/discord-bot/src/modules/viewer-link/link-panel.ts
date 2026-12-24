import { randomUUID } from "node:crypto";
import { DiscordAPIError, RESTJSONErrorCodes, type Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getServerSettings, updateServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { BotRefusalError } from "@/http/server-route";
import { isMessageChannel, type MessageChannel } from "@/lib/channel-checks";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { saveAfterSend } from "@/lib/save-after-send";
import { findPostPlace, postProblem } from "@/modules/welcome/post-place";
import { viewerLinkRow } from "./link-page";

// The message with the button that connects somebody's Twitch account. A server
// has at most one, and its settings say where. When somebody deletes it in
// Discord, it stays away until the streamer posts it again.

const TEXT = [
  "## Connect your Twitch account",
  "Then this server knows who you are on Twitch, and can give you roles for things like following or subscribing.",
  "Other servers you're in that use this bot, StreamWizard, can see the connection too. You can undo it any time on the same page.",
].join("\n");

const message = () => ({ content: TEXT, components: [viewerLinkRow()], allowedMentions: { parse: [] } });

/** Where the message is now. Both null: nowhere. */
export type LinkPanelPlace = { channelId: string; messageId: string } | { channelId: null; messageId: null };

/** Per server: two at once would both find no message and post one each. */
const alone = createOneAtATime();

const isCode = (error: unknown, ...codes: number[]) =>
  error instanceof DiscordAPIError && codes.includes(Number(error.code));

/**
 * Posts the message in a channel, moves it there, or takes it away with `null`.
 * Throws a BotRefusalError with what the streamer can do about it, and any
 * other error when Discord or the database gave no usable answer.
 */
export async function placeLinkPanel(guild: Guild, channelId: string | null): Promise<LinkPanelPlace> {
  const place = await alone(guild.id, () => (channelId ? post(guild, channelId) : takeAway(guild)));
  if (!place) throw new BotRefusalError("busy", "The bot is already working on this message. Give it a moment.");
  return place;
}

interface Posted {
  channelId: string;
  messageId: string;
}

async function readPosted(guildId: string): Promise<Posted | null> {
  const settings = await getServerSettings(supabase, guildId);
  if (!settings) throw new Error("A server without settings asked for its link message");
  const { link_channel_id: channelId, link_message_id: messageId } = settings;
  return channelId && messageId ? { channelId, messageId } : null;
}

async function save(guildId: string, posted: Posted | null): Promise<void> {
  const patch = { link_channel_id: posted?.channelId ?? null, link_message_id: posted?.messageId ?? null };
  if (!(await updateServerSettings(supabase, guildId, patch))) throw new Error("The server's settings are gone");
}

async function post(guild: Guild, channelId: string): Promise<LinkPanelPlace> {
  const place = await findPostPlace(guild, channelId, ["view", "send"]);
  if ("problem" in place) {
    if (place.problem === "channel_gone")
      throw new BotRefusalError("channel", "That channel is gone, or it isn't a text channel. Pick another one.");
    if (place.name === null)
      throw new BotRefusalError("channel", "The bot can't see that channel. Give it View Channel there.");
    throw new BotRefusalError("channel", `The bot is missing ${place.missing.join(" and ")} in #${place.name}.`);
  }

  const { channel } = place;
  const old = await readPosted(guild.id);
  if (old?.channelId === channel.id && (await refresh(channel, old.messageId))) return old;

  let messageId: string;
  // discord.js sends again when Discord's answer gets lost. With a nonce that isn't a second message.
  const nonce = discordNonce("link-panel", randomUUID());
  try {
    ({ id: messageId } = await channel.send({ ...message(), nonce, enforceNonce: true }));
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
    await saveAfterSend(() => save(guild.id, now));
  } catch (error) {
    // Nobody would know about this message, so nobody could move it or take it away.
    await channel.messages.delete(messageId).catch(() => {});
    throw error;
  }

  if (old && !(await isRemoved(guild, old))) {
    throw new BotRefusalError(
      "partly_sent",
      `The message is in #${channel.name} now, but the bot couldn't delete the old one. Delete that one yourself in Discord.`,
    );
  }
  return now;
}

/** Any no counts here: the new message is there and saved, so nothing would ever try the old one again. */
async function isRemoved(guild: Guild, old: Posted): Promise<boolean> {
  try {
    return await remove(guild, old);
  } catch (error) {
    reportError(error, "discord-bot viewer-link: remove the old message", { guildId: guild.id });
    return false;
  }
}

/** Brings the message in this channel up to date. False when it isn't there any more. */
async function refresh(channel: MessageChannel, messageId: string): Promise<boolean> {
  try {
    await channel.messages.edit(messageId, message());
    return true;
  } catch (error) {
    if (isCode(error, RESTJSONErrorCodes.UnknownMessage)) return false;
    throw error;
  }
}

async function takeAway(guild: Guild): Promise<LinkPanelPlace> {
  const old = await readPosted(guild.id);
  const isGone = !old || (await remove(guild, old));
  // Forgotten either way: asking again wouldn't change what the bot can see.
  await save(guild.id, null);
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
