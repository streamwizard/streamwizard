import { createDiscordThread, type DiscordChannel, DiscordChannelType, DiscordErrorCode, DiscordRefusedError } from "@repo/discord-api";
import { discordCreateThread } from "@repo/workflows/catalog/discord-messages";
import { stepText } from "../twitch/text";
import { StepError, type StepResult } from "../types";
import { defineDiscordHandler } from "./failures";
import { discordText } from "./message";
import { sendAtMostOnce } from "./once";
import { ownChannel, ownMessage } from "./servers";
import { AUDIT_LOG_REASON } from "./services";

/** Discord's longest thread name. */
const NAME_MAX = 100;

function started(serverId: string, threadId: string, message: string): StepResult {
  return { ok: true, message, outputs: { threadId, url: `https://discord.com/channels/${serverId}/${threadId}` } };
}

/** The kind of thread a channel holds. */
function threadType({ type }: DiscordChannel): number {
  switch (type) {
    case DiscordChannelType.GuildText:
      return DiscordChannelType.PublicThread;
    case DiscordChannelType.GuildAnnouncement:
      return DiscordChannelType.AnnouncementThread;
    case DiscordChannelType.AnnouncementThread:
    case DiscordChannelType.PublicThread:
    case DiscordChannelType.PrivateThread:
      throw new StepError("That's a thread already, and Discord has no threads inside threads. Pick a text channel.", false);
    case DiscordChannelType.GuildForum:
      throw new StepError('In a forum, every thread is a post with a message. Use the step "Make a Discord forum post".', false);
    default:
      throw new StepError("Threads only work in a text or announcement channel. Pick another one in this step.", false);
  }
}

export const createThreadHandler = defineDiscordHandler(
  discordCreateThread,
  { what: "starting the thread", needs: "View Channel and Create Public Threads in that channel" },
  async ({ config, scope, ctx, services, discord }) => {
    const name = discordText(config.name, scope, NAME_MAX);
    if (!name) return { skip: "The thread's name was empty." };

    if (config.under === "message") {
      const own = await ownMessage(discord, ctx, stepText(config.messageId, scope, false, 50));
      if (!own) return { skip: "There's no message of this workflow to start a thread under: it was deleted, or it was never sent." };
      // The first message of a forum post, which is that post's thread.
      if (own.channelId === own.messageId) return started(own.server.id, own.channelId, "The message has its thread");
      try {
        const thread = await createDiscordThread(own.channelId, { messageId: own.messageId, name, reason: AUDIT_LOG_REASON });
        return started(own.server.id, thread.id, "Started a thread under the message");
      } catch (error) {
        // One a message, so this is it: from a try whose answer got lost, or somebody was first. It has the message's id.
        if (!(error instanceof DiscordRefusedError) || error.code !== DiscordErrorCode.ThreadAlreadyExists) throw error;
        return started(own.server.id, own.messageId, "The message has its thread");
      }
    }

    const channelId = stepText(config.channelId, scope, false, 50);
    if (!channelId) return { skip: "There was no Discord channel to start a thread in." };
    const { server, channel } = await ownChannel(discord, ctx.userId, channelId);
    const type = threadType(channel);
    // Nothing marks a thread as this one, so a second try could make a second one.
    const thread = await sendAtMostOnce({ ctx, services }, () => createDiscordThread(channel.id, { name, type, reason: AUDIT_LOG_REASON }));
    return started(server.id, thread.id, `Started a thread in #${channel.name}`);
  },
);
