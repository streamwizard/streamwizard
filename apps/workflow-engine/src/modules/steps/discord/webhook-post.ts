import { DiscordRateLimitError, DiscordWebhookGoneError } from "@repo/discord-api";
import { parseDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { discordWebhookPost } from "@repo/workflows/catalog/discord";
import { stepText } from "../twitch/text";
import { defineHandler, StepError } from "../types";

/** Discord's message limit. */
const MESSAGE_MAX = 2000;

export const webhookPostHandler = defineHandler(discordWebhookPost, async ({ config, scope, ctx, services }) => {
  const webhook = parseDiscordWebhookUrl(config.webhookUrl);
  if (!webhook) throw new StepError("That isn't a Discord webhook URL. Paste it again from Discord.", false);
  const content = stepText(config.message, scope, ctx.test, MESSAGE_MAX);
  if (content === "" || content === "[test] ") return { skip: "The message was empty." };
  try {
    const sent = await services.discordWebhook(webhook, { content, ...(config.username ? { username: config.username } : {}) });
    return { ok: true, message: "Posted to Discord", outputs: { messageId: sent.id } };
  } catch (error) {
    if (error instanceof DiscordRateLimitError) {
      return { retryAt: new Date(Date.now() + Math.max(1, error.retryAfterSeconds) * 1000), reason: "Discord asked us to wait before posting." };
    }
    if (error instanceof DiscordWebhookGoneError) {
      throw new StepError("Discord says that webhook doesn't exist anymore.", false, { cause: error, note: "discord_webhook_gone" });
    }
    // Network trouble or Discord having a bad moment: BullMQ tries again. The message holds no token.
    throw new StepError("Posting to Discord failed. Trying again.", true, { cause: error });
  }
});
