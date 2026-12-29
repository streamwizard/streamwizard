import { DiscordErrorCode, endDiscordPoll, sendDiscordChannelMessage } from "@repo/discord-api";
import { toDiscordEmoji } from "@repo/schemas/discord-emoji";
import { DISCORD_POLL_LIMITS, discordCreatePoll, discordEndPoll } from "@repo/workflows/catalog/discord-polls";
import { stepText } from "../twitch/text";
import type { StepResult } from "../types";
import { defineDiscordHandler } from "./failures";
import { discordText } from "./message";
import { assertHoldsMessages, isGone, messageUrl } from "./messages";
import { sendWithNonce } from "./once";
import { pingFor } from "./pings";
import { ownChannel, ownMessage } from "./servers";

/** One answer for a poll that is gone and for one this workflow didn't start. */
const NO_POLL: StepResult = { skip: "There's no poll of this workflow to end: it was deleted, or it was never started." };

export const createPollHandler = defineDiscordHandler(
  discordCreatePoll,
  {
    what: "starting the poll",
    needs: "View Channel, Send Messages and Create Polls in that channel",
    check: "Check the emoji of its answers: one of a server only works when the bot is in that server.",
    refusals: { [DiscordErrorCode.NoPollsInChannel]: "Discord has no polls in that kind of channel. Pick a text channel." },
  },
  async ({ config, scope, ctx, services, discord }) => {
    const channelId = stepText(config.channelId, scope, false, 50);
    if (!channelId) return { skip: "There was no Discord channel to start a poll in." };
    if (!discordText(config.question, scope, DISCORD_POLL_LIMITS.question)) return { skip: "There was no question to ask." };
    const { server, channel } = await ownChannel(discord, ctx.userId, channelId);
    assertHoldsMessages(channel);
    // A test pings nobody.
    const ping = await pingFor(ctx.test ? "" : config.ping, scope, { server, channelId: channel.id, botId: discord.botId });
    const poll = {
      question: { text: discordText(config.question, scope, DISCORD_POLL_LIMITS.question, ctx.test) },
      answers: config.answers.map(({ text, emoji }) => ({ poll_media: { text, ...(emoji && { emoji: toDiscordEmoji(emoji) }) } })),
      duration: config.hours,
      allow_multiselect: config.multiple,
    };

    const messageId = await sendWithNonce({ ctx, services }, async (mark) => {
      const { id } = await sendDiscordChannelMessage(channel.id, { ...(ping.line && { content: ping.line }), poll, allowed_mentions: ping.allowed, ...mark });
      // Without this row the workflow can't end or delete its own poll later.
      await discord.recordMessage({ guildId: server.id, channelId: channel.id, messageId: id, workflowId: ctx.workflowId, userId: ctx.userId });
      return id;
    });
    return {
      ok: true,
      message: `Started the poll in #${channel.name}${ping.leftOut ? `, without the ping: ${ping.leftOut}` : ""}`,
      outputs: { messageId, url: messageUrl(server.id, channel.id, messageId) },
    };
  },
);

export const endPollHandler = defineDiscordHandler(
  discordEndPoll,
  { what: "ending the poll", needs: "View Channel in that channel" },
  async ({ config, scope, ctx, discord }) => {
    const own = await ownMessage(discord, ctx, stepText(config.messageId, scope, false, 50));
    if (!own) return NO_POLL;
    try {
      await endDiscordPoll(own.channelId, own.messageId);
    } catch (error) {
      if (!isGone(error)) throw error;
      await discord.forgetMessage(own);
      return NO_POLL;
    }
    return { ok: true, message: "Ended the poll" };
  },
);
