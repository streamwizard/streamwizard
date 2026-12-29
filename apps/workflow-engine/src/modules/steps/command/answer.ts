import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRequestError } from "@repo/discord-api";
import { commandAnswer } from "@repo/workflows/catalog/command";
import { discordText } from "../discord/message";
import { MaybeDoneError, maybeDone } from "../twitch/errors";
import { mayHaveArrived, sendAtMostOnce } from "../twitch/once";
import { sayInChat } from "../twitch/send-chat";
import { defineHandler, StepError, type StepInput, type StepResult } from "../types";

/** Discord's limit for the text of a message. */
const DISCORD_MAX = 2000;
const TOO_LATE: StepResult = { skip: "It was too late to answer in Discord: that works for 15 minutes after somebody uses the command." };

const answerLost = (error: unknown) => error instanceof DiscordWebhookRequestError && mayHaveArrived(error.status, error.code);

async function answerInDiscord(eventId: string, message: string, { scope, ctx, services }: StepInput<unknown>): Promise<StepResult> {
  if (ctx.test) return { skip: "A test doesn't answer in Discord: nobody used the command there." };
  const text = discordText(message, scope, DISCORD_MAX);
  if (!text) return { skip: "The answer was empty." };
  const { find, isFirst, send } = services.discordAnswer;
  const to = await find(eventId);
  if (!to) return TOO_LATE;
  try {
    // The first one replaces a text, so it may be sent again. Any other is a new message.
    if (await isFirst(eventId, ctx.idempotencyKey)) await send(to, text, "first");
    else await sendAtMostOnce({ ctx, services }, () => send(to, text, "more"), { lost: answerLost });
  } catch (error) {
    if (error instanceof MaybeDoneError) return maybeDone("Discord");
    if (error instanceof DiscordRateLimitError) {
      return { retryAt: new Date(Date.now() + Math.max(1, error.retryAfterSeconds) * 1000), reason: "Discord asked us to wait before answering." };
    }
    if (error instanceof DiscordWebhookGoneError) return TOO_LATE;
    // Trouble at Discord may pass. A no stays a no.
    throw new StepError("Answering in Discord failed.", error instanceof DiscordWebhookRequestError, { cause: error });
  }
  return { ok: true, message: "Answered in Discord" };
}

export const commandAnswerHandler = defineHandler(commandAnswer, async (input) => {
  const { answerTo } = input.ctx;
  if (!answerTo) return { skip: "No command started this, so there was nobody to answer." };
  if (answerTo.platform === "discord") return answerInDiscord(answerTo.eventId, input.config.message, input);
  const said = await sayInChat(input, { message: input.config.message, sendAs: "bot" });
  return "ok" in said ? { ok: true, message: "Answered in Twitch chat" } : said;
});
