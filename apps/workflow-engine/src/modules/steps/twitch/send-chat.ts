import { twitchSendChat } from "@repo/workflows/catalog/twitch";
import { defineHandler, StepError } from "../types";
import { isNotAllowed, twitchFailure } from "./errors";
import { stepText } from "./text";

export const sendChatHandler = defineHandler(twitchSendChat, async ({ config, scope, ctx, services }) => {
  const message = stepText(config.message, scope, ctx.test);
  if (message === "" || message === "[test] ") return { skip: "The message was empty." };
  let sent: Awaited<ReturnType<ReturnType<typeof services.twitch>["chat"]["sendMessage"]>>;
  try {
    sent = await services.twitch(ctx.broadcasterId).chat.sendMessage({ message, sender: config.sendAs });
  } catch (error) {
    if (isNotAllowed(error)) {
      const who = config.sendAs === "bot" ? "the StreamWizard bot" : "your account";
      throw new StepError(`Twitch doesn't let ${who} chat in your channel. Check that it isn't banned or timed out.`, false, { cause: error });
    }
    return twitchFailure(error, "Chat message");
  }
  const result = sent.data[0];
  if (!result?.is_sent) {
    throw new StepError(`Twitch didn't send the message${result?.drop_reason ? `: ${result.drop_reason.message}` : "."}`, false);
  }
  // Our own message must not trigger a workflow again (loop guard).
  await services.rememberSentMessage(result.message_id, ctx.broadcasterId, ctx.chainDepth, ctx.chatterId);
  return { ok: true, message: "Sent a chat message", outputs: { messageId: result.message_id } };
});
