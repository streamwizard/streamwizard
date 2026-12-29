import {
  deleteDiscordChannelMessage,
  deleteDiscordThread,
  type DiscordChannel,
  DiscordChannelType,
  DiscordErrorCode,
  DiscordForbiddenError,
  DiscordRefusedError,
  DiscordUnknownChannelError,
  DiscordUnknownMessageError,
  editDiscordChannelMessage,
  pinDiscordMessage,
  publishToFollowers,
  sendDiscordChannelMessage,
} from "@repo/discord-api";
import { discordDeleteMessage, discordEditMessage, discordPinMessage, discordSendMessage } from "@repo/workflows/catalog/discord-messages";
import { reportError } from "@repo/sentry";
import { stepText } from "../twitch/text";
import { StepError, type StepResult } from "../types";
import { defineDiscordHandler } from "./failures";
import { buildMessage } from "./message";
import { sendWithNonce } from "./once";
import { pingFor } from "./pings";
import { ownChannel, ownMessage } from "./servers";
import { AUDIT_LOG_REASON } from "./services";

export const messageUrl = (serverId: string, channelId: string, messageId: string) => `https://discord.com/channels/${serverId}/${channelId}/${messageId}`;

/** What Discord mostly refuses a message for. */
const CHECK_MESSAGE = "Check its embed, pictures and buttons.";

/** One answer for a message that is gone and for one this workflow didn't send. */
const NO_MESSAGE: StepResult = { skip: "There's no message of this workflow to change: it was deleted, or it was never sent." };

const CLOSED_THREAD = "Discord closed the post or thread that message is in, because it was quiet for a while. Write something in it, and it opens again.";

/** Why nothing can be posted in this channel, for the kinds that hold no messages of their own. */
export function assertHoldsMessages({ type }: DiscordChannel): void {
  if (type === DiscordChannelType.GuildForum) {
    throw new StepError('That\'s a forum, where every message is a post with a title. Use the step "Make a Discord forum post", or pick a text channel.', false);
  }
  if (type === DiscordChannelType.GuildMedia) throw new StepError("That's a media channel, where every post needs a picture or video file. Pick a text channel.", false);
  if (type === DiscordChannelType.GuildCategory) throw new StepError("That's a category, not a channel. Pick a text channel.", false);
}

export const sendMessageHandler = defineDiscordHandler(
  discordSendMessage,
  { what: "posting the message", needs: "View Channel, Send Messages and Embed Links in that channel", check: CHECK_MESSAGE },
  async ({ config, scope, ctx, services, discord }) => {
    const channelId = stepText(config.channelId, scope, false, 50);
    if (!channelId) return { skip: "There was no Discord channel to post in." };
    const { server, channel } = await ownChannel(discord, ctx.userId, channelId);
    assertHoldsMessages(channel);
    // A test pings nobody.
    const ping = await pingFor(ctx.test ? "" : config.ping, scope, { server, channelId: channel.id, botId: discord.botId });
    const message = buildMessage(config, scope, { test: ctx.test, line: ping.line });
    if (!message) return { skip: "There was nothing to post." };

    const messageId = await sendWithNonce({ ctx, services }, async (mark) => {
      const { id } = await sendDiscordChannelMessage(channel.id, { ...message, allowed_mentions: ping.allowed, ...mark });
      // Without this row the workflow can't change or delete its own message later.
      await discord.recordMessage({ guildId: server.id, channelId: channel.id, messageId: id, workflowId: ctx.workflowId, userId: ctx.userId });
      return id;
    });
    // A test stays in the streamer's own server. One more try after a crash publishes nothing twice.
    if (config.sendToFollowers && !ctx.test && channel.type === DiscordChannelType.GuildAnnouncement) {
      await publishToFollowers(channel.id, messageId).catch((error: unknown) =>
        reportError(error, "workflows.discord-publish", { workflowId: ctx.workflowId, guildId: server.id }),
      );
    }
    return {
      ok: true,
      message: `Posted in #${channel.name}${ping.leftOut ? `, without the ping: ${ping.leftOut}` : ""}`,
      outputs: { messageId, url: messageUrl(server.id, channel.id, messageId) },
    };
  },
);

export const isGone = (error: unknown) => error instanceof DiscordUnknownMessageError || error instanceof DiscordUnknownChannelError;

export const editMessageHandler = defineDiscordHandler(
  discordEditMessage,
  {
    what: "editing the message",
    needs: "View Channel and Send Messages in that channel",
    check: CHECK_MESSAGE,
    refusals: { [DiscordErrorCode.ThreadIsArchived]: CLOSED_THREAD },
  },
  async ({ config, scope, ctx, discord }) => {
    const own = await ownMessage(discord, ctx, stepText(config.messageId, scope, false, 50));
    if (!own) return NO_MESSAGE;
    const message = buildMessage(config, scope, { test: ctx.test });
    if (!message) return { skip: "There was nothing left to say, so the message stayed as it was." };
    try {
      await editDiscordChannelMessage(own.channelId, own.messageId, message);
    } catch (error) {
      if (!isGone(error)) throw error;
      await discord.forgetMessage(own);
      return NO_MESSAGE;
    }
    return { ok: true, message: "Edited the message", outputs: { messageId: own.messageId, url: messageUrl(own.server.id, own.channelId, own.messageId) } };
  },
);

export const deleteDiscordMessageHandler = defineDiscordHandler(
  discordDeleteMessage,
  { what: "deleting the message", needs: "View Channel in that channel" },
  async ({ config, scope, ctx, discord }) => {
    const own = await ownMessage(discord, ctx, stepText(config.messageId, scope, false, 50));
    if (!own) return NO_MESSAGE;
    // A forum post and its first message have one id. Without that message an empty post would stay behind, so the post goes.
    const isPost = own.channelId === own.messageId;
    try {
      await (isPost ? deleteDiscordThread(own.channelId, AUDIT_LOG_REASON) : deleteDiscordChannelMessage(own.channelId, own.messageId, AUDIT_LOG_REASON));
    } catch (error) {
      if (isPost && error instanceof DiscordForbiddenError && error.code === DiscordErrorCode.MissingPermissions) {
        throw new StepError("Discord didn't allow deleting the post. The StreamWizard bot needs Manage Threads (Manage Posts) in that forum.", false, { cause: error });
      }
      if (!(error instanceof DiscordUnknownChannelError)) throw error;
    }
    await discord.forgetMessage(own);
    return { ok: true, message: isPost ? "Deleted the forum post" : "Deleted the message" };
  },
);

export const pinMessageHandler = defineDiscordHandler(
  discordPinMessage,
  {
    what: "pinning the message",
    needs: "View Channel, Read Message History and Pin Messages in that channel",
    refusals: { [DiscordErrorCode.ThreadIsArchived]: CLOSED_THREAD },
  },
  async ({ config, scope, ctx, discord }) => {
    const own = await ownMessage(discord, ctx, stepText(config.messageId, scope, false, 50));
    if (!own) return NO_MESSAGE;
    try {
      await pinDiscordMessage(own.channelId, own.messageId, AUDIT_LOG_REASON);
    } catch (error) {
      if (error instanceof DiscordRefusedError && error.code === DiscordErrorCode.MaxPins) {
        return { skip: "That channel has as many pinned messages as Discord allows. Unpin one in Discord first." };
      }
      if (!isGone(error)) throw error;
      await discord.forgetMessage(own);
      return NO_MESSAGE;
    }
    return { ok: true, message: "Pinned the message" };
  },
);
