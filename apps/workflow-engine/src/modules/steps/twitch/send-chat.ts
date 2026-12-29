import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { STREAMWIZARD_BOT_USER_ID, type TwitchApi } from "@repo/twitch-api";
import { twitchSendChat } from "@repo/workflows/catalog/twitch";
import { SENT_CHAT_TTL_SECONDS } from "@repo/workflows/sent-chat";
import { defineHandler, StepError, type StepInput, type StepResult } from "../types";
import { helixStatus, isNotAllowed, MaybeDoneError, twitchFailure } from "./errors";
import { sendOnce } from "./once";
import { stepText } from "./text";

const allowBotReport = createReportThrottle({ intervalMs: 60 * 60_000 });

type SentMessage = Awaited<ReturnType<TwitchApi["chat"]["sendMessage"]>>["data"][number];

export const sendChatHandler = defineHandler(twitchSendChat, ({ config, ...input }) => sayInChat(input, config));

/** Fills in a text and says it in the streamer's chat. */
export async function sayInChat({ scope, ctx, services }: Omit<StepInput<unknown>, "config">, config: { message: string; sendAs: "bot" | "broadcaster"; maxValueLength?: number }): Promise<StepResult> {
  const message = stepText(config.message, scope, ctx.test, undefined, config.maxValueLength);
  if (message === "" || message === "[test] ") return { skip: "The message was empty." };
  const senderId = config.sendAs === "bot" ? STREAMWIZARD_BOT_USER_ID : ctx.broadcasterId;
  let result: SentMessage | undefined;
  try {
    result = await sendOnce(
      { ctx, services },
      {
        find: async (sentAt): Promise<SentMessage | null> => {
          const messageId = await services.findSentChat(ctx.broadcasterId, senderId, message, ctx.idempotencyKey);
          // What came by in chat is only kept for so long: after that, not finding it says nothing.
          if (messageId === null && Date.now() - sentAt > SENT_CHAT_TTL_SECONDS * 1000) throw new MaybeDoneError();
          return messageId === null ? null : { message_id: messageId, is_sent: true, drop_reason: null };
        },
        send: async () => (await services.twitch(ctx.broadcasterId).chat.sendMessage({ message, sender: config.sendAs })).data[0],
      },
    );
  } catch (error) {
    if (isNotAllowed(error)) {
      const who = config.sendAs === "bot" ? "the StreamWizard bot" : "your account";
      throw new StepError(`Twitch doesn't let ${who} chat in your channel. Check that it isn't banned or timed out.`, false, { cause: error });
    }
    if (config.sendAs === "bot" && helixStatus(error) === 401) {
      // Their permission was checked just before, so it's likely our bot that lost its own. Then nobody's messages go out.
      if (allowBotReport("401")) reportError(error, "steps.bot_refused");
      throw new StepError("Twitch refused the StreamWizard bot. Reconnect Twitch, and let us know if that doesn't help.", false, { cause: error, note: "reconnect_twitch" });
    }
    return twitchFailure(error, "Chat message");
  }
  // Slow mode, followers only, the same text twice, held by AutoMod: an everyday no.
  if (!result?.is_sent) return { skip: `Twitch didn't show the message${result?.drop_reason ? `: ${result.drop_reason.message}` : "."}` };
  // Our own message must not trigger a workflow again (loop guard). It is in
  // chat by now, so a failure here must not fail the step: a retry would send it twice.
  try {
    await services.rememberSentMessage(result.message_id, ctx.broadcasterId, ctx.chainDepth, ctx.chatterId, ctx.idempotencyKey);
  } catch (error) {
    reportError(error, "steps.remember_message", { runId: ctx.runId, seq: ctx.seq });
  }
  return { ok: true, message: "Sent a chat message", outputs: { messageId: result.message_id } };
}
