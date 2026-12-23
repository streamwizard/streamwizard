import { reportError } from "@repo/sentry";
import { STREAMWIZARD_BOT_USER_ID, type TwitchApi } from "@repo/twitch-api";
import { twitchSendChat } from "@repo/workflows/catalog/twitch";
import { defineHandler, StepError } from "../types";
import { isNotAllowed, twitchFailure } from "./errors";
import { sendOnce } from "./once";
import { stepText } from "./text";

type SentMessage = Awaited<ReturnType<TwitchApi["chat"]["sendMessage"]>>["data"][number];

export const sendChatHandler = defineHandler(twitchSendChat, async ({ config, scope, ctx, services }) => {
  const message = stepText(config.message, scope, ctx.test);
  if (message === "" || message === "[test] ") return { skip: "The message was empty." };
  const senderId = config.sendAs === "bot" ? STREAMWIZARD_BOT_USER_ID : ctx.broadcasterId;
  let result: SentMessage | undefined;
  try {
    result = await sendOnce(
      { ctx, services },
      {
        find: async (): Promise<SentMessage | null> => {
          const messageId = await services.findSentChat(ctx.broadcasterId, senderId, message);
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
    return twitchFailure(error, "Chat message");
  }
  // Slow mode, followers only, the same text twice, held by AutoMod: an everyday no.
  if (!result?.is_sent) return { skip: `Twitch didn't show the message${result?.drop_reason ? `: ${result.drop_reason.message}` : "."}` };
  // Our own message must not trigger a workflow again (loop guard). It is in
  // chat by now, so a failure here must not fail the step: a retry would send it twice.
  try {
    await services.rememberSentMessage(result.message_id, ctx.broadcasterId, ctx.chainDepth, ctx.chatterId);
  } catch (error) {
    reportError(error, "steps.remember_message", { runId: ctx.runId, seq: ctx.seq });
  }
  return { ok: true, message: "Sent a chat message", outputs: { messageId: result.message_id } };
});
