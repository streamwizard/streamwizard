import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRefusedError, DiscordWebhookRequestError } from "@repo/discord-api";
import { parseDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { discordWebhookPost } from "@repo/workflows/catalog/discord";
import { MaybeDoneError, maybeDone } from "../twitch/errors";
import { mayHaveArrived, sendAtMostOnce } from "../twitch/once";
import { stepText } from "../twitch/text";
import { defineHandler, StepError } from "../types";
import { buildEmbed } from "./embed";

/** Discord's message limit. */
const MESSAGE_MAX = 2000;
/** Discord refuses a post with one of these in its name. */
const FORBIDDEN_IN_NAME = /discord|clyde/i;
/** Discord's code for a forum channel's webhook: every post there must be a thread of its own. */
const NEEDS_THREAD = 220001;

function refusal(error: DiscordWebhookRefusedError): string {
  if (error.code === NEEDS_THREAD) return "That webhook posts in a forum channel, which doesn't work here. Make one for a text channel.";
  return error.status === 400 ? "Discord refused the post. Check the name, picture and embed." : "Discord refused the post.";
}

/** Whether the post may be in Discord although the call failed. */
const answerLost = (error: unknown) => error instanceof DiscordWebhookRequestError && mayHaveArrived(error.status, error.code);

export const webhookPostHandler = defineHandler(discordWebhookPost, async ({ config, scope, ctx, services }) => {
  const webhook = parseDiscordWebhookUrl(config.webhookUrl);
  if (!webhook) throw new StepError("That isn't a Discord webhook URL. Paste it again from Discord.", false);
  const fill = (template: string, max: number) => (template ? stepText(template, scope, false, max) : "");
  const embed = config.embed ? buildEmbed(config.embed, fill, new Date()) : null;
  // A test run says so even when the post is only an embed.
  const message = config.message ? stepText(config.message, scope, ctx.test, MESSAGE_MAX) : ctx.test && embed ? "[test]" : "";
  if ((message === "" || message === "[test] ") && !embed) return { skip: "There was nothing to post." };
  const name = fill(config.username, 80);
  const username = FORBIDDEN_IN_NAME.test(name) ? "" : name;
  const avatarUrl = fill(config.avatarUrl, 2048);
  try {
    const post = {
      content: message === "[test] " ? "[test]" : message,
      ...(username ? { username } : {}),
      ...(/^https:\/\/\S+$/.test(avatarUrl) ? { avatarUrl } : {}),
      ...(embed ? { embeds: [embed] } : {}),
    };
    const sent = await sendAtMostOnce({ ctx, services }, () => services.discordWebhook(webhook, post), { lost: answerLost });
    const renamed = name === username ? "" : ` under the webhook's own name: Discord doesn't allow "${name}"`;
    return { ok: true, message: `Posted to Discord${renamed}`, outputs: { messageId: sent.id } };
  } catch (error) {
    if (error instanceof MaybeDoneError) return maybeDone("Discord");
    if (error instanceof DiscordRateLimitError) {
      return { retryAt: new Date(Date.now() + Math.max(1, error.retryAfterSeconds) * 1000), reason: "Discord asked us to wait before posting." };
    }
    if (error instanceof DiscordWebhookGoneError) {
      throw new StepError("Discord says that webhook doesn't exist anymore.", false, { cause: error, note: "discord_webhook_gone" });
    }
    if (error instanceof DiscordWebhookRefusedError) {
      throw new StepError(refusal(error), false, { cause: error });
    }
    // Network trouble or Discord having a bad moment: BullMQ tries again. The message holds no token.
    throw new StepError("Posting to Discord failed.", true, { cause: error });
  }
});
