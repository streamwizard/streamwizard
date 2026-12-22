import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRefusedError } from "@repo/discord-api";
import { parseDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { discordWebhookPost } from "@repo/workflows/catalog/discord";
import { stepText } from "../twitch/text";
import { defineHandler, StepError } from "../types";
import { buildEmbed } from "./embed";

/** Discord's message limit. */
const MESSAGE_MAX = 2000;

export const webhookPostHandler = defineHandler(discordWebhookPost, async ({ config, scope, ctx, services }) => {
  const webhook = parseDiscordWebhookUrl(config.webhookUrl);
  if (!webhook) throw new StepError("That isn't a Discord webhook URL. Paste it again from Discord.", false);
  const fill = (template: string, max: number) => (template ? stepText(template, scope, false, max) : "");
  const embed = config.embed ? buildEmbed(config.embed, fill, new Date()) : null;
  // A test run says so even when the post is only an embed.
  const message = config.message ? stepText(config.message, scope, ctx.test, MESSAGE_MAX) : ctx.test && embed ? "[test]" : "";
  if ((message === "" || message === "[test] ") && !embed) return { skip: "There was nothing to post." };
  const username = fill(config.username, 80);
  const avatarUrl = fill(config.avatarUrl, 2048);
  try {
    const sent = await services.discordWebhook(webhook, {
      content: message === "[test] " ? "[test]" : message,
      ...(username ? { username } : {}),
      ...(/^https:\/\/\S+$/.test(avatarUrl) ? { avatarUrl } : {}),
      ...(embed ? { embeds: [embed] } : {}),
    });
    return { ok: true, message: "Posted to Discord", outputs: { messageId: sent.id } };
  } catch (error) {
    if (error instanceof DiscordRateLimitError) {
      return { retryAt: new Date(Date.now() + Math.max(1, error.retryAfterSeconds) * 1000), reason: "Discord asked us to wait before posting." };
    }
    if (error instanceof DiscordWebhookGoneError) {
      throw new StepError("Discord says that webhook doesn't exist anymore.", false, { cause: error, note: "discord_webhook_gone" });
    }
    if (error instanceof DiscordWebhookRefusedError) {
      throw new StepError("Discord refused the post. Check the name, picture and embed.", false, { cause: error });
    }
    // Network trouble or Discord having a bad moment: BullMQ tries again. The message holds no token.
    throw new StepError("Posting to Discord failed. Trying again.", true, { cause: error });
  }
});
